"""Persistent PaddleOCR bridge for an OCR installation in another Python runtime."""

from __future__ import annotations

import base64
import contextlib
import io
import json
import sys
from typing import Any

import numpy as np
from PIL import Image

_PREFIX = "VISKIT_OCR_JSON:"


def _write(payload: dict[str, Any]) -> None:
    print(f"{_PREFIX}{json.dumps(payload, ensure_ascii=False, separators=(',', ':'))}", flush=True)


def _load_engine() -> Any:
    with contextlib.redirect_stdout(sys.stderr):
        from paddleocr import PaddleOCR

        return PaddleOCR(lang="ch", show_log=False)


def _recognize(engine: Any, encoded_image: str) -> list[dict[str, Any]]:
    image_bytes = base64.b64decode(encoded_image, validate=True)
    image = np.array(Image.open(io.BytesIO(image_bytes)).convert("RGB"))
    with contextlib.redirect_stdout(sys.stderr):
        result = engine.ocr(image, cls=False)

    boxes: list[dict[str, Any]] = []
    for line in (result or [[]])[0] or []:
        points, (text, confidence) = line[0], line[1]
        xs = [int(point[0]) for point in points]
        ys = [int(point[1]) for point in points]
        boxes.append(
            {
                "x": min(xs),
                "y": min(ys),
                "w": max(xs) - min(xs),
                "h": max(ys) - min(ys),
                "text": str(text),
                "confidence": float(confidence),
            }
        )
    return boxes


def main() -> None:
    try:
        engine = _load_engine()
    except Exception as exc:  # noqa: BLE001 - serialized for the parent process
        _write({"error": f"OCR engine startup failed: {exc}"})
        return

    for raw_line in sys.stdin:
        try:
            request = json.loads(raw_line)
            boxes = _recognize(engine, str(request["image"]))
            _write({"boxes": boxes})
        except Exception as exc:  # noqa: BLE001 - keep the worker alive for later images
            _write({"error": f"OCR recognition failed: {exc}"})


if __name__ == "__main__":
    main()
