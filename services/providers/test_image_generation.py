from __future__ import annotations

import base64
import unittest
from typing import Any
from unittest.mock import patch

import httpx

from services.providers.image_generation import UniversalImageGenerationAdapter


class ChatGPT2APIImageGenerationTest(unittest.TestCase):
    def test_generation_uses_pixel_size_not_aspect_ratio_for_size_payload(self) -> None:
        captured: dict[str, Any] = {}
        adapter = UniversalImageGenerationAdapter(
            base_url="http://example.test",
            api_key_env="IGNORED",
            api_key="test-key",
            model="gpt-image-2",
            role="image",
            adapter="chatgpt2api",
            max_retry_attempts=1,
        )

        def fake_post_json(
            url: str, payload: dict[str, Any], headers: dict[str, str]
        ) -> dict[str, Any]:
            captured["url"] = url
            captured["payload"] = payload
            captured["headers"] = headers
            return {"data": [{"b64_json": base64.b64encode(b"png").decode("ascii")}]}

        adapter._post_json = fake_post_json  # type: ignore[method-assign]

        with patch("services.providers.image_generation.record_cost") as record_cost:
            response = adapter.generate("prompt", size="1536x864", n=1)

        self.assertEqual(response.images, [b"png"])
        self.assertEqual(captured["payload"]["size"], "1536x864")
        self.assertNotEqual(captured["payload"]["size"], "16:9")
        record_cost.assert_called_once()

    def test_chatgpt2api_rounds_pixel_size_to_multiple_of_16(self) -> None:
        captured: dict[str, Any] = {}
        adapter = UniversalImageGenerationAdapter(
            base_url="http://example.test",
            api_key_env="IGNORED",
            api_key="test-key",
            model="gpt-image-2",
            role="image",
            adapter="chatgpt2api",
            max_retry_attempts=1,
        )

        def fake_post_json(
            url: str, payload: dict[str, Any], headers: dict[str, str]
        ) -> dict[str, Any]:
            captured["payload"] = payload
            return {"data": [{"b64_json": base64.b64encode(b"png").decode("ascii")}]}

        adapter._post_json = fake_post_json  # type: ignore[method-assign]

        with patch("services.providers.image_generation.record_cost"):
            response = adapter.generate("prompt", size="1080x1350", n=1)

        self.assertEqual(response.resolution, "1088x1360")
        self.assertEqual(captured["payload"]["size"], "1088x1360")


class LinkAIImageGenerationTest(unittest.TestCase):
    def test_img2img_payload_uses_inline_key_and_downloads_response_url(self) -> None:
        captured: dict[str, Any] = {}
        source = b"\x89PNG\r\n\x1a\nsource-image"
        adapter = UniversalImageGenerationAdapter(
            base_url="",
            api_key_env="SHOULD_NOT_BE_READ",
            api_key="request-only-key",
            model="",
            role="image",
            adapter="linkai",
            max_retry_attempts=1,
        )

        def fake_post_json(
            url: str, payload: dict[str, Any], headers: dict[str, str]
        ) -> dict[str, Any]:
            captured["url"] = url
            captured["payload"] = payload
            captured["headers"] = headers
            return {"data": [{"url": "https://cdn.example.test/generated.png"}]}

        def fake_download(url: str) -> bytes:
            captured["download_url"] = url
            return b"generated-image"

        adapter._post_json = fake_post_json  # type: ignore[method-assign]
        adapter._decode_url_or_download = fake_download  # type: ignore[method-assign]

        with patch("services.providers.image_generation.record_cost"):
            response = adapter.generate(
                "keep the product unchanged",
                size="2048x2048",
                reference_images=[(source, "image/png")],
                aspect_ratio="1:1",
                quality="medium",
            )

        encoded_source = base64.b64encode(source).decode("ascii")
        self.assertEqual(
            captured["url"], "https://api.lk888.ai/api/v1/images/generations"
        )
        self.assertEqual(
            captured["headers"],
            {
                "Authorization": "Bearer request-only-key",
                "Content-Type": "application/json",
            },
        )
        self.assertEqual(
            captured["payload"],
            {
                "model": "gpt-image-2",
                "prompt": "keep the product unchanged",
                "images": [f"data:image/png;base64,{encoded_source}"],
                "size": "2048x2048",
                "quality": "medium",
            },
        )
        self.assertEqual(captured["download_url"], "https://cdn.example.test/generated.png")
        self.assertEqual(response.images, [b"generated-image"])
        self.assertEqual(response.model, "gpt-image-2")

    def test_pixel_sizes_remain_pixel_sizes_for_lingkeai(self) -> None:
        captured_sizes: list[str] = []
        adapter = UniversalImageGenerationAdapter(
            base_url="https://api.lk888.ai/api/v1/images/generations",
            api_key_env="IGNORED",
            api_key="test-key",
            model="gpt-image-2",
            role="image",
            adapter="linkai",
            max_retry_attempts=1,
        )

        def fake_post_json(
            url: str, payload: dict[str, Any], headers: dict[str, str]
        ) -> dict[str, Any]:
            captured_sizes.append(str(payload["size"]))
            return {"data": [{"b64_json": base64.b64encode(b"png").decode("ascii")}]}

        adapter._post_json = fake_post_json  # type: ignore[method-assign]

        with patch("services.providers.image_generation.record_cost"):
            for size in ("1024x1024", "2048x2048", "4096x4096"):
                adapter.generate("prompt", size=size)

        self.assertEqual(captured_sizes, ["1024x1024", "2048x2048", "4096x4096"])

    def test_timeout_task_id_is_recovered_by_polling(self) -> None:
        adapter = UniversalImageGenerationAdapter(
            base_url="https://api.lk888.ai/api",
            api_key_env="IGNORED",
            api_key="test-key",
            model="gpt-image-2",
            role="image",
            adapter="linkai",
            max_retry_attempts=1,
        )
        request = httpx.Request(
            "POST", "https://api.lk888.ai/api/v1/images/generations"
        )
        response = httpx.Response(
            504,
            json={"error": {"task_id": "lingke-task-123"}},
            request=request,
        )

        def fake_post_json(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
            raise httpx.HTTPStatusError(
                "gateway timeout", request=request, response=response
            )

        captured: dict[str, str] = {}

        def fake_poll(task_id: str) -> dict[str, Any]:
            captured["task_id"] = task_id
            return {"data": [{"b64_json": base64.b64encode(b"png").decode("ascii")}]}

        adapter._post_json = fake_post_json  # type: ignore[method-assign]
        adapter._poll_linkai_task = fake_poll  # type: ignore[method-assign]

        with patch("services.providers.image_generation.record_cost"):
            generated = adapter.generate("prompt", size="1024x1024")

        self.assertEqual(captured["task_id"], "lingke-task-123")
        self.assertEqual(generated.images, [b"png"])


if __name__ == "__main__":
    unittest.main()
