from __future__ import annotations

import io
import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from apps.api.routes import mvp as mvp_route


def _png_bytes(color: tuple[int, int, int] = (235, 74, 65)) -> bytes:
    output = io.BytesIO()
    Image.new("RGB", (32, 32), color).save(output, format="PNG")
    return output.getvalue()


def _mask_bytes(value: int = 255) -> bytes:
    output = io.BytesIO()
    Image.new("L", (32, 32), value).save(output, format="PNG")
    return output.getvalue()


class MvpRouteTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.previous_output_dir = os.environ.get("IMAGEGEN_OUTPUT_DIR")
        os.environ["IMAGEGEN_OUTPUT_DIR"] = str(Path(self.tmp.name) / "imagegen")
        mvp_route._JOBS.clear()
        mvp_route._TASKS.clear()
        self.preflight_patcher = patch.object(
            mvp_route,
            "_preflight_lingke_sync",
            return_value=mvp_route._LingkePreflight(
                pixel_size="2048x2048",
                balance=1.25,
                generation_mode="edit",
                declared_params=frozenset({"prompt", "size", "quality", "images"}),
            ),
        )
        self.preflight = self.preflight_patcher.start()
        self.ocr_patcher = patch.object(
            mvp_route, "_detect_texts_safely", return_value=("unavailable", [])
        )
        self.ocr_patcher.start()
        self.foreground_patcher = patch.object(
            mvp_route,
            "extract_foreground_mask",
            return_value=mvp_route.ForegroundMask(
                png_bytes=_mask_bytes(), coverage=0.42, method="test-mask"
            ),
        )
        self.foreground_patcher.start()
        app = FastAPI()
        app.include_router(mvp_route.router)
        self.client_context = TestClient(app)
        self.client = self.client_context.__enter__()

    def tearDown(self) -> None:
        self.client_context.__exit__(None, None, None)
        self.foreground_patcher.stop()
        self.ocr_patcher.stop()
        self.preflight_patcher.stop()
        mvp_route._JOBS.clear()
        mvp_route._TASKS.clear()
        if self.previous_output_dir is None:
            os.environ.pop("IMAGEGEN_OUTPUT_DIR", None)
        else:
            os.environ["IMAGEGEN_OUTPUT_DIR"] = self.previous_output_dir
        self.tmp.cleanup()

    def _wait_for_terminal(self, job_id: str) -> dict[str, object]:
        for _ in range(100):
            response = self.client.get(f"/api/mvp/jobs/{job_id}")
            self.assertEqual(response.status_code, 200)
            body = response.json()
            if body["status"] in {"succeeded", "failed"}:
                return body
            time.sleep(0.01)
        self.fail("MVP generation job did not finish")

    def test_generates_single_image_without_exposing_key(self) -> None:
        key = "sk-linkai-test-secret-123456"
        with patch.object(mvp_route, "_generate_linkai_sync", return_value=_png_bytes()) as run:
            response = self.client.post(
                "/api/mvp/generate",
                files={"image": ("product.png", _png_bytes(), "image/png")},
                data={
                    "api_key": key,
                    "prompt": "背景使用浅米色，保留包装上所有文字",
                    "style": "premium-color",
                    "angle": "original",
                    "fidelity": "strict",
                    "resolution": "2K",
                    "quality": "medium",
                },
            )

            self.assertEqual(response.status_code, 202)
            created = response.json()
            self.assertNotIn(key, response.text)
            self.assertEqual(created["progress"], 10)
            terminal = self._wait_for_terminal(created["job_id"])

        self.assertEqual(terminal["status"], "succeeded")
        self.assertEqual(terminal["progress"], 100)
        self.assertEqual(terminal["count"], 1)
        self.assertEqual(len(terminal["output_urls"]), 1)
        self.assertTrue(terminal["identity_lock"])
        self.assertEqual(terminal["identity_lock_mode"], "pixel")
        self.assertEqual(terminal["identity_lock_coverage"], 0.42)
        mask = self.client.get(str(terminal["mask_url"]))
        self.assertEqual(mask.status_code, 200)
        self.assertTrue(mask.content.startswith(b"\x89PNG"))
        self.assertIn(terminal["ocr"]["status"], {"ready", "empty", "unavailable"})
        self.assertEqual(len(terminal["quality_scores"]), 1)
        self.assertEqual(terminal["quality_scores"][0]["index"], 1)
        self.assertEqual(terminal["quality_scores"][0]["product_similarity"], 100)
        self.assertNotIn(key, str(terminal))
        self.assertIn("背景使用浅米色", str(terminal["effective_prompt"]))
        output = self.client.get(str(terminal["output_url"]))
        self.assertEqual(output.status_code, 200)
        self.assertEqual(output.headers["content-type"], "image/png")
        self.assertTrue(output.content.startswith(b"\x89PNG"))
        self.assertEqual(run.call_count, 1)
        self.assertEqual(run.call_args.kwargs["api_key"], key)
        self.assertEqual(run.call_args.kwargs["pixel_size"], "2048x2048")
        self.assertEqual(run.call_args.kwargs["generation_mode"], "edit")
        self.assertIn("images", run.call_args.kwargs["declared_params"])

    def test_analyzes_image_without_api_key(self) -> None:
        with patch.object(
            mvp_route,
            "_detect_texts_safely",
            return_value=("ready", ["每日坚果", "净含量 500g"]),
        ):
            response = self.client.post(
                "/api/mvp/analyze",
                files={"image": ("product.png", _png_bytes(), "image/png")},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "ready")
        self.assertEqual(response.json()["texts"], ["每日坚果", "净含量 500g"])
        self.assertFalse(response.json()["confirmed"])
        self.assertEqual(response.json()["detected_category"], "食品饮料")
        self.assertEqual(
            response.json()["style_recommendations"][0]["style"],
            "food-appetite",
        )

    def test_confirmed_ocr_text_replaces_automatic_ocr_for_generation(self) -> None:
        confirmed = ["用户修改后的卖点", "规格 2 件装"]
        with patch.object(mvp_route, "_generate_linkai_sync", return_value=_png_bytes()) as run:
            response = self.client.post(
                "/api/mvp/generate",
                files={"image": ("product.png", _png_bytes(), "image/png")},
                data={
                    "api_key": "sk-valid-enough-key",
                    "ocr_texts_json": json.dumps(confirmed, ensure_ascii=False),
                },
            )
            self.assertEqual(response.status_code, 202)
            terminal = self._wait_for_terminal(response.json()["job_id"])

        self.assertTrue(terminal["ocr"]["confirmed"])
        self.assertEqual(terminal["ocr"]["texts"], confirmed)
        self.assertTrue(terminal["text_rendered"])
        self.assertIn("用户修改后的卖点", run.call_args.kwargs["prompt"])
        self.assertIn("规格 2 件装", run.call_args.kwargs["prompt"])
        self.assertIn("不要绘制任何可见文字", run.call_args.kwargs["prompt"])

    def test_generates_up_to_ten_separate_results(self) -> None:
        key = "sk-linkai-test-secret-multiple"
        with patch.object(
            mvp_route,
            "_generate_linkai_sync",
            side_effect=[_png_bytes((index * 20, 100, 200)) for index in range(10)],
        ) as run:
            response = self.client.post(
                "/api/mvp/generate",
                files={"image": ("product.png", _png_bytes(), "image/png")},
                data={"api_key": key, "count": "10"},
            )
            self.assertEqual(response.status_code, 202)
            terminal = self._wait_for_terminal(response.json()["job_id"])

        self.assertEqual(terminal["status"], "succeeded")
        self.assertEqual(terminal["count"], 10)
        self.assertEqual(len(terminal["output_urls"]), 10)
        self.assertEqual(len(terminal["quality_scores"]), 10)
        self.assertEqual(run.call_count, 10)
        for output_url in terminal["output_urls"]:
            output = self.client.get(str(output_url))
            self.assertEqual(output.status_code, 200)
            self.assertTrue(output.content.startswith(b"\x89PNG"))

    def test_low_score_auto_retry_keeps_the_better_result(self) -> None:
        replace_score = mvp_route.ImageQualityResult(
            overall=42,
            product_similarity=45,
            color_consistency=50,
            visual_change=20,
            text_accuracy=None,
            decision="replace",
            notes=("需要替换",),
        )
        pass_score = mvp_route.ImageQualityResult(
            overall=91,
            product_similarity=94,
            color_consistency=88,
            visual_change=24,
            text_accuracy=None,
            decision="pass",
            notes=("通过",),
        )
        with (
            patch.object(
                mvp_route,
                "_generate_linkai_sync",
                side_effect=[_png_bytes((20, 20, 20)), _png_bytes((220, 220, 220))],
            ) as run,
            patch.object(
                mvp_route,
                "score_generated_image",
                side_effect=[replace_score, pass_score],
            ),
        ):
            response = self.client.post(
                "/api/mvp/generate",
                files={"image": ("product.png", _png_bytes(), "image/png")},
                data={"api_key": "sk-valid-enough-key", "auto_retry": "true"},
            )
            terminal = self._wait_for_terminal(response.json()["job_id"])

        self.assertEqual(run.call_count, 2)
        self.assertTrue(terminal["auto_retry"])
        self.assertEqual(terminal["retry_count"], 1)
        self.assertEqual(terminal["quality_scores"][0]["overall"], 91)

    def test_ai_text_mode_retries_ocr_mismatch_without_program_overlay(self) -> None:
        mismatched = mvp_route.ImageQualityResult(
            overall=70,
            product_similarity=90,
            color_consistency=80,
            visual_change=20,
            text_accuracy=50,
            decision="review",
            notes=("文字不完整",),
        )
        matched = mvp_route.ImageQualityResult(
            overall=92,
            product_similarity=88,
            color_consistency=84,
            visual_change=25,
            text_accuracy=100,
            decision="pass",
            notes=("通过",),
        )
        with (
            patch.object(
                mvp_route,
                "_generate_linkai_sync",
                side_effect=[_png_bytes((30, 30, 30)), _png_bytes((220, 220, 220))],
            ) as run,
            patch.object(
                mvp_route,
                "score_generated_image",
                side_effect=[mismatched, matched],
            ),
            patch.object(mvp_route, "render_confirmed_texts") as render,
        ):
            response = self.client.post(
                "/api/mvp/generate",
                files={"image": ("product.png", _png_bytes(), "image/png")},
                data={
                    "api_key": "sk-valid-enough-key",
                    "text_mode": "ai",
                    "ai_text_retry": "true",
                    "ocr_texts_json": json.dumps(["双面毛巾", "40×40CM"]),
                },
            )
            terminal = self._wait_for_terminal(response.json()["job_id"])

        self.assertEqual(run.call_count, 2)
        render.assert_not_called()
        self.assertEqual(terminal["text_mode"], "ai")
        self.assertFalse(terminal["text_rendered"])
        self.assertEqual(terminal["text_retry_count"], 1)
        self.assertEqual(terminal["quality_scores"][0]["text_accuracy"], 100)
        self.assertIn("上一次 OCR 未完全匹配", run.call_args.kwargs["prompt"])

    def test_template_result_can_be_rerendered_without_generation_call(self) -> None:
        with patch.object(mvp_route, "_generate_linkai_sync", return_value=_png_bytes()):
            response = self.client.post(
                "/api/mvp/generate",
                files={"image": ("product.png", _png_bytes(), "image/png")},
                data={
                    "api_key": "sk-valid-enough-key",
                    "ocr_texts_json": json.dumps(["初始标题", "初始规格"]),
                },
            )
            terminal = self._wait_for_terminal(response.json()["job_id"])

        self.assertTrue(terminal["can_rerender_text"])
        with (
            patch.object(
                mvp_route,
                "render_confirmed_texts",
                return_value=_png_bytes((20, 180, 120)),
            ) as render,
            patch.object(
                mvp_route,
                "_detect_texts_safely",
                return_value=("ready", ["新标题", "新规格"]),
            ),
        ):
            rerendered = self.client.post(
                f"/api/mvp/jobs/{terminal['job_id']}/rerender-text",
                json={
                    "texts": ["新标题", "新规格"],
                    "template": "bestseller",
                    "position": "top-left",
                    "scale": 112,
                    "accent_color": "#ff4d35",
                    "panel_opacity": 76,
                },
            )

        self.assertEqual(rerendered.status_code, 200)
        body = rerendered.json()
        self.assertEqual(body["text_template"], "bestseller")
        self.assertEqual(body["text_scale"], 112)
        self.assertEqual(body["ocr"]["texts"], ["新标题", "新规格"])
        options = render.call_args.kwargs["options"]
        self.assertEqual(options.accent_color, "#ff4d35")
        self.assertEqual(options.panel_opacity, 76)

    def test_completed_job_survives_memory_reset_and_downloads_archive(self) -> None:
        key = "sk-history-test-secret"
        with patch.object(mvp_route, "_generate_linkai_sync", return_value=_png_bytes()):
            response = self.client.post(
                "/api/mvp/generate",
                files={"image": ("product.png", _png_bytes(), "image/png")},
                data={"api_key": key},
            )
            job_id = response.json()["job_id"]
            terminal = self._wait_for_terminal(job_id)

        self.assertEqual(terminal["status"], "succeeded")
        mvp_route._JOBS.clear()
        restored = self.client.get(f"/api/mvp/jobs/{job_id}")
        self.assertEqual(restored.status_code, 200)
        self.assertEqual(restored.json()["job_id"], job_id)
        self.assertNotIn(key, restored.text)

        history = self.client.get("/api/mvp/jobs?limit=10")
        self.assertEqual(history.status_code, 200)
        self.assertEqual(history.json()[0]["job_id"], job_id)
        archive = self.client.get(f"/api/mvp/jobs/{job_id}/archive")
        self.assertEqual(archive.status_code, 200)
        self.assertEqual(archive.headers["content-type"], "application/zip")
        self.assertTrue(archive.content.startswith(b"PK"))

    def test_legacy_job_folder_is_imported_for_source_reuse(self) -> None:
        job_id = "mvp_0123456789abcdef0123456789abcdef"
        job_dir = Path(os.environ["IMAGEGEN_OUTPUT_DIR"]) / "mvp" / job_id
        job_dir.mkdir(parents=True)
        (job_dir / "source.png").write_bytes(_png_bytes())
        (job_dir / "result-01.png").write_bytes(_png_bytes((10, 20, 30)))

        history = self.client.get("/api/mvp/jobs?limit=10")

        self.assertEqual(history.status_code, 200)
        self.assertEqual(history.json()[0]["job_id"], job_id)
        self.assertEqual(history.json()[0]["status"], "succeeded")
        self.assertTrue((job_dir / "job.json").is_file())
        source = self.client.get(f"/api/mvp/jobs/{job_id}/source")
        self.assertEqual(source.status_code, 200)
        self.assertTrue(source.content.startswith(b"\x89PNG"))

    def test_rejects_generation_count_above_ten(self) -> None:
        response = self.client.post(
            "/api/mvp/generate",
            files={"image": ("product.png", _png_bytes(), "image/png")},
            data={"api_key": "sk-valid-enough-key", "count": "11"},
        )
        self.assertEqual(response.status_code, 422)

    def test_upstream_error_is_safe_and_actionable(self) -> None:
        key = "sk-linkai-test-secret-987654"
        with patch.object(
            mvp_route,
            "_generate_linkai_sync",
            side_effect=RuntimeError(f"upstream HTTP 401 for {key}"),
        ):
            response = self.client.post(
                "/api/mvp/generate",
                files={"image": ("product.png", _png_bytes(), "image/png")},
                data={"api_key": key},
            )
            self.assertEqual(response.status_code, 202)
            terminal = self._wait_for_terminal(response.json()["job_id"])

        self.assertEqual(terminal["status"], "failed")
        self.assertEqual(
            terminal["error_message"],
            "灵客 AI 未通过鉴权：请检查 Key，仅填写 Key 本体，不要带 Bearer 前缀",
        )
        self.assertNotIn(key, str(terminal))

    def test_bearer_prefix_is_removed_before_upstream_calls(self) -> None:
        key = "lingke-test-secret-123456"
        with patch.object(
            mvp_route, "_generate_linkai_sync", return_value=_png_bytes()
        ) as run:
            response = self.client.post(
                "/api/mvp/generate",
                files={"image": ("product.png", _png_bytes(), "image/png")},
                data={"api_key": f"Bearer {key}"},
            )
            terminal = self._wait_for_terminal(response.json()["job_id"])

        self.assertEqual(terminal["status"], "succeeded")
        self.assertEqual(self.preflight.call_args.kwargs["api_key"], key)
        self.assertEqual(run.call_args.kwargs["api_key"], key)

    def test_rejects_non_image_upload(self) -> None:
        response = self.client.post(
            "/api/mvp/generate",
            files={"image": ("not-image.txt", b"hello", "application/octet-stream")},
            data={"api_key": "sk-valid-enough-key"},
        )
        self.assertEqual(response.status_code, 415)


class LingkePreflightTest(unittest.TestCase):
    def test_discovers_model_size_and_checks_balance(self) -> None:
        seen_paths: list[str] = []

        def handler(request: httpx.Request) -> httpx.Response:
            self.assertEqual(request.headers["Authorization"], "Bearer test-key")
            seen_paths.append(request.url.path)
            payloads = {
                "/api/v1/skills": {
                    "code": 200,
                    "data": {"apis": [{"path": "/v1/media/generate"}]},
                },
                "/api/v1/skills/guide": {
                    "code": 200,
                    "data": {"image_sizes": ["1024x1024", "2048x2048"]},
                },
                "/api/v1/skills/models/gpt-image-2": {
                    "code": 200,
                    "data": {
                        "name": "gpt-image-2",
                        "available": True,
                        "params": {
                            "prompt": {"required": True},
                            "size": ["1024x1024", "2048x2048"],
                            "quality": ["low", "medium", "high"],
                            "images": {"type": "array"},
                        },
                    },
                },
                "/api/v1/skills/balance": {
                    "code": 200,
                    "data": {"balance": 1.25},
                },
            }
            return httpx.Response(200, json=payloads[request.url.path])

        client = httpx.Client(transport=httpx.MockTransport(handler))
        with patch.object(mvp_route, "make_session", return_value=client):
            result = mvp_route._preflight_lingke_sync(
                api_key="test-key",
                resolution="2K",
            )

        self.assertEqual(result.pixel_size, "2048x2048")
        self.assertEqual(result.balance, 1.25)
        self.assertEqual(result.generation_mode, "media")
        self.assertEqual(
            result.declared_params,
            frozenset({"prompt", "size", "quality", "images"}),
        )
        self.assertEqual(
            seen_paths,
            [
                "/api/v1/skills",
                "/api/v1/skills/guide",
                "/api/v1/skills/models/gpt-image-2",
                "/api/v1/skills/balance",
            ],
        )

    def test_media_generation_submits_and_polls_task(self) -> None:
        image = _png_bytes()
        seen: dict[str, object] = {}

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/api/v1/media/generate":
                seen["payload"] = json.loads(request.content.decode("utf-8"))
                return httpx.Response(
                    200,
                    json={"code": 200, "data": {"task_id": "task-123"}},
                )
            if request.url.path == "/api/v1/skills/task-status":
                seen["task_id"] = request.url.params.get("task_id")
                return httpx.Response(
                    200,
                    json={
                        "code": 200,
                        "is_final": True,
                        "state": "success",
                        "result_url": "https://cdn.example.test/result.png",
                    },
                )
            if request.url.host == "cdn.example.test":
                return httpx.Response(200, content=image)
            return httpx.Response(404)

        client = httpx.Client(transport=httpx.MockTransport(handler))
        with patch.object(mvp_route, "make_session", return_value=client):
            generated = mvp_route._generate_lingke_media_sync(
                api_key="test-key",
                image_bytes=image,
                image_mime="image/png",
                prompt="保留商品",
                pixel_size="2048x2048",
                quality="medium",
                declared_params=frozenset(
                    {"prompt", "size", "quality", "images"}
                ),
            )

        self.assertEqual(generated, image)
        self.assertEqual(seen["task_id"], "task-123")
        payload = seen["payload"]
        self.assertIsInstance(payload, dict)
        self.assertEqual(payload["model"], "gpt-image-2")
        self.assertEqual(payload["params"]["size"], "2048x2048")

    def test_model_sizes_take_priority_over_global_guide_examples(self) -> None:
        selected = mvp_route._select_square_size(
            {"data": {"params": {"size": ["1024x1024"]}}},
            {"data": {"examples": ["2048x2048", "4096x4096"]}},
            "2K",
        )
        self.assertEqual(selected, "1024x1024")

    def test_parameter_error_keeps_sanitized_upstream_detail(self) -> None:
        error = mvp_route._LingkeApiError(
            "LingkeAI /v1/media/generate: size must be 1024x1024",
            status_code=400,
            error_code="invalid_request_error",
        )
        self.assertEqual(
            mvp_route._friendly_error(error),
            "灵客 AI 参数错误：LingkeAI /v1/media/generate: size must be 1024x1024",
        )

    def test_media_400_retries_safe_size_then_edit_contract(self) -> None:
        parameter_error = mvp_route._LingkeApiError(
            "bad params",
            status_code=400,
            error_code="invalid_request_error",
        )
        with (
            patch.object(
                mvp_route,
                "_generate_lingke_media_sync",
                side_effect=[parameter_error, parameter_error],
            ) as media,
            patch.object(
                mvp_route,
                "_generate_lingke_edit_sync",
                return_value=b"generated",
            ) as sync,
        ):
            result = mvp_route._generate_linkai_sync(
                api_key="test-key",
                image_bytes=_png_bytes(),
                image_mime="image/png",
                prompt="保留商品",
                pixel_size="2048x2048",
                quality="medium",
                generation_mode="media",
                declared_params=frozenset({"prompt", "size", "images"}),
            )

        self.assertEqual(result, b"generated")
        self.assertEqual(media.call_count, 2)
        self.assertEqual(sync.call_args.kwargs["pixel_size"], "1024x1024")

    def test_local_reference_uses_multipart_edit_adapter(self) -> None:
        image = _png_bytes()
        with patch.object(mvp_route, "UniversalImageGenerationAdapter") as adapter_type:
            adapter_type.return_value.generate.return_value = SimpleNamespace(
                images=[b"edited"]
            )
            result = mvp_route._generate_lingke_edit_sync(
                api_key="test-key",
                image_bytes=image,
                image_mime="image/png",
                prompt="保留商品",
                pixel_size="1024x1024",
                quality="medium",
            )

        self.assertEqual(result, b"edited")
        self.assertEqual(adapter_type.call_args.kwargs["adapter"], "openai")
        self.assertEqual(
            adapter_type.call_args.kwargs["base_url"],
            "https://api.lk888.ai/api",
        )
        generate = adapter_type.return_value.generate
        self.assertEqual(generate.call_args.kwargs["reference_images"], [(image, "image/png")])
        self.assertEqual(generate.call_args.kwargs["aspect_ratio"], "1:1")

    def test_channel_policy_error_is_not_reported_as_bad_key(self) -> None:
        error = mvp_route._LingkeApiError(
            "forbidden",
            status_code=403,
            error_code="model_unavailable",
        )
        self.assertEqual(
            mvp_route._friendly_error(error),
            "Key 已被识别，但当前没有 gpt-image-2 渠道权限，请在灵客后台检查模型权限",
        )


if __name__ == "__main__":
    unittest.main()
