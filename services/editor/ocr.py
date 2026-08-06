from __future__ import annotations

import atexit
import base64
import json
import os
import shutil
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any

from services.editor.types import TextBox

_engine: Any | None = None
_external_python: str | None | bool = None
_external_worker: subprocess.Popen[str] | None = None
_external_lock = threading.Lock()
_WORKER_PREFIX = "VISKIT_OCR_JSON:"


class OcrUnavailableError(RuntimeError):
    """Raised when no usable local OCR runtime can be found."""


def _get_engine() -> Any:
    global _engine
    if _engine is None:
        try:
            from paddleocr import PaddleOCR  # type: ignore[import-not-found]  # heavy import, lazy
        except ModuleNotFoundError as exc:
            if exc.name == "paddleocr":
                raise OcrUnavailableError("paddleocr is not installed") from exc
            raise

        _engine = PaddleOCR(lang="ch", show_log=False)
    return _engine


def _python_candidates() -> list[Path]:
    candidates: list[Path] = []
    configured = os.environ.get("VISKIT_OCR_PYTHON", "").strip()
    if configured:
        candidates.append(Path(configured))

    for command in ("python3.11", "python311"):
        resolved = shutil.which(command)
        if resolved:
            candidates.append(Path(resolved))

    local_app_data = os.environ.get("LOCALAPPDATA")
    if local_app_data:
        python_root = Path(local_app_data) / "Programs" / "Python"
        candidates.extend(sorted(python_root.glob("Python3*/python.exe"), reverse=True))

    unique: list[Path] = []
    seen: set[str] = set()
    current = Path(sys.executable).resolve()
    for candidate in candidates:
        try:
            resolved = candidate.expanduser().resolve()
        except OSError:
            continue
        key = os.path.normcase(str(resolved))
        if key in seen or resolved == current or not resolved.is_file():
            continue
        seen.add(key)
        unique.append(resolved)
    return unique


def _find_external_python() -> str | None:
    global _external_python
    if isinstance(_external_python, str):
        return _external_python
    if _external_python is False:
        return None

    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    for candidate in _python_candidates():
        paddle_cli = candidate.parent / "Scripts" / "paddleocr.exe"
        if paddle_cli.is_file():
            _external_python = str(candidate)
            return _external_python
        try:
            probe = subprocess.run(
                [str(candidate), "-c", "import paddleocr, paddle"],
                capture_output=True,
                check=False,
                timeout=45,
                creationflags=creation_flags,
            )
        except (OSError, subprocess.SubprocessError):
            continue
        if probe.returncode == 0:
            _external_python = str(candidate)
            return _external_python

    _external_python = False
    return None


def _stop_external_worker() -> None:
    global _external_worker
    worker = _external_worker
    _external_worker = None
    if worker is None or worker.poll() is not None:
        return
    worker.terminate()
    try:
        worker.wait(timeout=3)
    except subprocess.TimeoutExpired:
        worker.kill()


atexit.register(_stop_external_worker)


def _start_external_worker(python_executable: str) -> subprocess.Popen[str]:
    global _external_worker
    worker = _external_worker
    if worker is not None and worker.poll() is None:
        return worker

    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    worker_path = Path(__file__).with_name("_ocr_worker.py")
    worker = subprocess.Popen(
        [python_executable, "-u", str(worker_path)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
        creationflags=creation_flags,
        env={**os.environ, "PYTHONIOENCODING": "utf-8"},
    )
    _external_worker = worker
    return worker


def _detect_with_external(image_bytes: bytes) -> list[TextBox]:
    python_executable = _find_external_python()
    if python_executable is None:
        raise OcrUnavailableError("paddleocr is not installed in a discoverable Python runtime")

    request = json.dumps(
        {"image": base64.b64encode(image_bytes).decode("ascii")}, separators=(",", ":")
    )
    with _external_lock:
        for attempt in range(2):
            worker = _start_external_worker(python_executable)
            if worker.stdin is None or worker.stdout is None:
                _stop_external_worker()
                continue
            try:
                worker.stdin.write(f"{request}\n")
                worker.stdin.flush()
                while True:
                    line = worker.stdout.readline()
                    if not line:
                        raise RuntimeError("local OCR worker stopped unexpectedly")
                    if not line.startswith(_WORKER_PREFIX):
                        continue
                    payload = json.loads(line[len(_WORKER_PREFIX) :])
                    if payload.get("error"):
                        raise RuntimeError(str(payload["error"]))
                    return [TextBox(**box) for box in payload.get("boxes", [])]
            except (BrokenPipeError, OSError, json.JSONDecodeError):
                _stop_external_worker()
                if attempt == 0:
                    continue
                raise
    raise RuntimeError("local OCR worker did not return a result")


def _paddle_result_to_boxes(result: Any) -> list[TextBox]:
    boxes: list[TextBox] = []
    for line in (result or [[]])[0] or []:
        pts, (text, conf) = line[0], line[1]
        xs = [int(p[0]) for p in pts]
        ys = [int(p[1]) for p in pts]
        boxes.append(
            TextBox(
                x=min(xs),
                y=min(ys),
                w=max(xs) - min(xs),
                h=max(ys) - min(ys),
                text=text,
                confidence=float(conf),
            )
        )
    return boxes


def detect_text_boxes(image_bytes: bytes) -> list[TextBox]:
    try:
        engine = _get_engine()
    except OcrUnavailableError:
        return _detect_with_external(image_bytes)

    from io import BytesIO

    import numpy as np
    from PIL import Image

    img = np.array(Image.open(BytesIO(image_bytes)).convert("RGB"))
    return _paddle_result_to_boxes(engine.ocr(img, cls=False))


__all__ = ["OcrUnavailableError", "detect_text_boxes"]
