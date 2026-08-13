from __future__ import annotations

import asyncio
import io
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from apps.api.routes import set_generation as route


def _png_bytes() -> bytes:
    output = io.BytesIO()
    Image.new("RGB", (24, 24), (220, 220, 220)).save(output, format="PNG")
    return output.getvalue()


class SetGenerationOzonTest(unittest.TestCase):
    def setUp(self) -> None:
        route._JOBS.clear()
        route._TASKS.clear()
        route._ANALYSIS_CACHE.clear()
        app = FastAPI()
        app.include_router(route.router)
        self.client_context = TestClient(app)
        self.client = self.client_context.__enter__()

    def tearDown(self) -> None:
        self.client_context.__exit__(None, None, None)
        route._JOBS.clear()
        route._TASKS.clear()
        route._ANALYSIS_CACHE.clear()

    def test_json_parser_accepts_common_mimo_content_wrappers(self) -> None:
        expected = {"product_name": "Bottle", "selling_points": ["500 ml"]}

        self.assertEqual(
            route._parse_json_object("```json\n" + json.dumps(expected) + "\n```", "invalid"),
            expected,
        )
        self.assertEqual(
            route._parse_json_object(
                "识别结果如下：\n" + json.dumps(expected) + "\n请检查。", "invalid"
            ),
            expected,
        )
        self.assertEqual(
            route._parse_json_object(
                [{"type": "text", "text": json.dumps(expected)}], "invalid"
            ),
            expected,
        )

    def test_page_reference_selection_uses_tagged_evidence_not_first_uploads(self) -> None:
        spec = route.SetOutputSpec(
            id="oz-rich-package",
            title="包装",
            prompt="x" * 20,
            aspect_ratio="1:1",
        )
        job = route._SetJob(
            job_id="set_" + "a" * 32,
            mode="detail",
            root=Path("."),
            references=[(_png_bytes(), "image/png") for _ in range(6)],
            reference_purposes=["overall", "detail", "scene", "package", "accessory", "anchor"],
            outputs=[route._SetOutput(spec=spec)],
            created_at="2026-01-01T00:00:00Z",
        )
        references, indices = route._references_for_output(job, job.outputs[0])

        self.assertEqual(indices[:2], [4, 5])
        self.assertEqual(len(references), len(indices))

    def test_failure_category_classifies_upstream_api_errors(self) -> None:
        self.assertEqual(route._failure_category("upstream HTTP 400"), "api")

    def test_mimo_product_recognition_disables_thinking_for_json_response(self) -> None:
        captured: dict[str, object] = {}

        class FakeAdapter:
            def __init__(self, **_kwargs: object) -> None:
                return None

            def analyze(self, *_args: object, **kwargs: object) -> SimpleNamespace:
                captured.update(kwargs)
                return SimpleNamespace(text=json.dumps({"product_name": "Bottle"}))

        with patch.object(route, "OpenAICompatibleAdapter", FakeAdapter):
            result = route._analyze_one_with_mimo(
                api_key="mimo-key-123456",
                image=_png_bytes(),
                description="",
                index=0,
            )

        self.assertEqual(result["product_name"], "Bottle")
        self.assertEqual(captured["thinking"], {"type": "disabled"})

    def test_mimo_product_recognition_can_enable_deep_thinking(self) -> None:
        captured: dict[str, object] = {}

        class FakeAdapter:
            def __init__(self, **_kwargs: object) -> None:
                return None

            def analyze(self, *_args: object, **kwargs: object) -> SimpleNamespace:
                captured.update(kwargs)
                return SimpleNamespace(text=json.dumps({"product_name": "Bottle"}))

        with patch.object(route, "OpenAICompatibleAdapter", FakeAdapter):
            route._analyze_one_with_mimo(
                api_key="mimo-key-123456",
                image=_png_bytes(),
                description="",
                index=0,
                thinking_enabled=True,
            )

        self.assertEqual(captured["thinking"], {"type": "enabled"})
        self.assertEqual(captured["max_completion_tokens"], 12_000)

    def test_deep_copy_falls_back_to_fast_json_when_reasoning_has_no_final_content(self) -> None:
        captured_payloads: list[dict[str, object]] = []

        class FakeResponse:
            status_code = 200

            def __init__(self, content: object) -> None:
                self._content = content

            def json(self) -> dict[str, object]:
                return {"choices": [{"message": {"content": self._content}}]}

        class FakeSession:
            def __enter__(self) -> FakeSession:
                return self

            def __exit__(self, *_args: object) -> None:
                return None

            def post(self, *_args: object, **kwargs: object) -> FakeResponse:
                payload = kwargs["json"]
                assert isinstance(payload, dict)
                captured_payloads.append(payload)
                if payload["thinking"] == {"type": "enabled"}:
                    return FakeResponse("")
                return FakeResponse(
                    json.dumps(
                        {
                            "copies": [
                                {
                                    "id": "oz-feature",
                                    "headline": "Объем 500 ml",
                                    "subtitle": "Объем указан на упаковке",
                                    "headline_zh": "容量 500 ml",
                                    "subtitle_zh": "包装上标有容量",
                                }
                            ]
                        }
                    )
                )

        with patch.object(route, "make_session", return_value=FakeSession()):
            result = route._generate_copy_suggestions(
                api_key="mimo-key-123456",
                product_name="Bottle X1",
                brand="ACME",
                category="家居日用",
                selling_points=["容量 500 ml"],
                evidence=["包装可见 500 ml"],
                plan=[route.CopyPlanItem(id="oz-feature", title="卖点", description="容量")],
                copy_prompt=route._OZON_COPY_PROMPT,
                thinking_enabled=True,
            )

        self.assertEqual(result["oz-feature"].headline, "Объем 500 ml")
        self.assertEqual(captured_payloads[0]["max_completion_tokens"], 16_000)
        self.assertEqual(captured_payloads[1]["thinking"], {"type": "disabled"})

    def test_ozon_analysis_returns_dedicated_russian_copy(self) -> None:
        analysis = {
            "product_name": "Bottle X1",
            "brand": "ACME",
            "category": "家居日用",
            "brand_color": "#EEEEEE",
            "selling_points": ["容量 500 ml"],
            "evidence": ["包装正面可见 500 ml"],
        }
        plan = json.dumps(
            [
                {"id": "oz-main", "title": "OZ-01 标准首图", "description": "无营销文字"},
                {"id": "oz-feature", "title": "OZ-02 核心卖点", "description": "一个事实卖点"},
            ],
            ensure_ascii=False,
        )
        style_options = json.dumps(
            [
                {
                    "id": "ozon-tech-clarity",
                    "label": "Ozon 科技清晰",
                    "description": "适合设备与工具",
                    "direction": "冷灰背景、结构化信息与清晰侧光",
                }
            ],
            ensure_ascii=False,
        )
        russian_copy = {
            "oz-feature": route.CopySuggestion(
                headline="Объём 500 ml",
                subtitle="Точный объём указан на упаковке",
                headline_zh="容量 500 ml",
                subtitle_zh="包装上标有准确容量",
            )
        }
        with (
            patch.object(
                route, "_analyze_one_with_mimo", return_value=analysis
            ) as mimo_analysis,
            patch.object(
                route,
                "_generate_ozon_copy_suggestions",
                return_value=russian_copy,
            ) as ozon_copy,
            patch.object(
                route,
                "_recommend_ozon_visual_style",
                return_value=("ozon-tech-clarity", "设备结构清晰，适合冷静科技信息图"),
            ) as style_recommendation,
            patch.object(
                route,
                "_generate_copy_suggestions",
                side_effect=AssertionError("Ozon must not use the Chinese copy path"),
            ),
        ):
            response = self.client.post(
                "/api/set-generation/analyze",
                data={
                    "mimo_api_key": "test-key-123456",
                    "description": "容量 500 ml",
                    "copy_plan_json": plan,
                    "style_options_json": style_options,
                    "platform": "ozon",
                    "ozon_product_recognition_deep_thinking": "true",
                    "ozon_russian_copy_deep_thinking": "true",
                },
                files={"images": ("product.png", _png_bytes(), "image/png")},
            )

        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["copy_suggestions"]["oz-feature"]["headline"], "Объём 500 ml")
        self.assertEqual(body["copy_suggestions"]["oz-feature"]["headline_zh"], "容量 500 ml")
        self.assertNotIn("oz-main", body["copy_suggestions"])
        self.assertEqual(body["recommended_style_id"], "ozon-tech-clarity")
        self.assertEqual(body["recommended_style_reason"], "设备结构清晰，适合冷静科技信息图")
        self.assertEqual(body["selling_points"], ["容量 500 ml"])
        generated_plan = ozon_copy.call_args.kwargs["plan"]
        self.assertEqual([item.id for item in generated_plan], ["oz-feature"])
        self.assertTrue(ozon_copy.call_args.kwargs["thinking_enabled"])
        self.assertTrue(mimo_analysis.call_args.kwargs["thinking_enabled"])
        self.assertEqual(style_recommendation.call_args.kwargs["styles"][0].id, "ozon-tech-clarity")

    def test_reuses_image_recognition_for_the_same_uploaded_image(self) -> None:
        analysis = {
            "product_name": "Bottle X1",
            "brand": "ACME",
            "category": "家居日用",
            "selling_points": ["容量 500 ml"],
            "evidence": ["包装正面可见 500 ml"],
        }
        copy = {
            "feature": route.CopySuggestion(
                headline="容量 500 ml",
                subtitle="包装正面可见容量标识",
            )
        }
        plan = json.dumps(
            [{"id": "feature", "title": "核心卖点", "description": "一个事实卖点"}],
            ensure_ascii=False,
        )
        data = {
            "mimo_api_key": "test-key-123456",
            "copy_plan_json": plan,
            "platform": "pinduoduo",
        }
        with (
            patch.object(route, "_analyze_one_with_mimo", return_value=analysis) as mimo_analysis,
            patch.object(route, "_generate_copy_suggestions", return_value=copy),
        ):
            first = self.client.post(
                "/api/set-generation/analyze",
                data=data,
                files={"images": ("product.png", _png_bytes(), "image/png")},
            )
            second = self.client.post(
                "/api/set-generation/analyze",
                data=data,
                files={"images": ("product.png", _png_bytes(), "image/png")},
            )

        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(second.status_code, 200, second.text)
        self.assertEqual(mimo_analysis.call_count, 1)

    def test_ozon_copy_generator_uses_russian_prompt_not_chinese_prompt(self) -> None:
        suggestion = {
            "oz-feature": route.CopySuggestion(
                headline="Объём 500 ml",
                subtitle="Точный объём указан на упаковке",
                headline_zh="容量 500 ml",
                subtitle_zh="包装上标有准确容量",
            )
        }
        plan = [
            route.CopyPlanItem(
                id="oz-feature",
                title="OZ-02 核心卖点",
                description="一个事实卖点",
            )
        ]
        with patch.object(
            route, "_generate_copy_suggestions", return_value=suggestion
        ) as generator:
            result = route._generate_ozon_copy_suggestions(
                api_key="mimo-key-123456",
                product_name="Bottle X1",
                brand="ACME",
                category="家居日用",
                selling_points=["容量 500 ml"],
                evidence=["包装可见 500 ml"],
                plan=plan,
            )

        self.assertEqual(result, suggestion)
        copy_prompt = generator.call_args.kwargs["copy_prompt"]
        self.assertIs(copy_prompt, route._OZON_COPY_PROMPT)
        self.assertIn("естественном русском языке", copy_prompt)
        self.assertNotEqual(copy_prompt, route._COPY_PROMPT)
        self.assertFalse(generator.call_args.kwargs["thinking_enabled"])

    def test_ozon_copy_generator_passes_deep_thinking_setting_to_mimo(self) -> None:
        suggestion = {
            "oz-feature": route.CopySuggestion(
                headline="Объем 500 ml",
                subtitle="Точный объем указан на упаковке",
                headline_zh="容量 500 ml",
                subtitle_zh="包装上标有准确容量",
            )
        }
        plan = [
            route.CopyPlanItem(
                id="oz-feature",
                title="OZ-02 核心卖点",
                description="一个事实卖点",
            )
        ]
        with patch.object(
            route, "_generate_copy_suggestions", return_value=suggestion
        ) as generator:
            route._generate_ozon_copy_suggestions(
                api_key="mimo-key-123456",
                product_name="Bottle X1",
                brand="ACME",
                category="家居日用",
                selling_points=["容量 500 ml"],
                evidence=["包装可见 500 ml"],
                plan=plan,
                thinking_enabled=True,
            )

        self.assertTrue(generator.call_args.kwargs["thinking_enabled"])

    def test_ozon_copy_generator_rejects_chinese_mixed_into_russian_copy(self) -> None:
        suggestion = {
            "oz-feature": route.CopySuggestion(
                headline="Жёлтая перчатка",
                subtitle="Жёлтая перчатка 分区设计 для очистки",
                headline_zh="黄色手套",
                subtitle_zh="黄色分区设计手套，用于清洁",
            )
        }
        plan = [
            route.CopyPlanItem(
                id="oz-feature",
                title="OZ-02 核心卖点",
                description="一个事实卖点",
            )
        ]
        with patch.object(
            route, "_generate_copy_suggestions", return_value=suggestion
        ) as generator:
            with self.assertRaisesRegex(RuntimeError, "含有中文字符"):
                route._generate_ozon_copy_suggestions(
                    api_key="mimo-key-123456",
                    product_name="Glove X1",
                    brand="ACME",
                    category="家居日用",
                    selling_points=["黄色主体"],
                    evidence=["图片可见黄色主体"],
                    plan=plan,
                )
        self.assertEqual(generator.call_count, 2)

    def test_ozon_copy_rejects_unconfirmed_information_as_marketing_copy(self) -> None:
        copy = route.CopySuggestion(
            headline="Полотенце для уборки",
            subtitle="Точные размеры и вес не подтверждены",
            headline_zh="清洁毛巾",
            subtitle_zh="具体尺寸和重量信息未确认",
        )

        problem = route._ozon_russian_copy_problem(copy)

        self.assertIsNotNone(problem)
        assert problem is not None
        self.assertIn("资料未确认", problem)

    def test_ozon_generation_policy_is_server_enforced(self) -> None:
        spec = route.SetOutputSpec(
            id="oz-main",
            title="OZ-01 标准首图",
            prompt="生成完整居中的真实商品，保持包装一致并只使用已确认事实。",
            aspect_ratio="1:1",
        )
        job = route._SetJob(
            job_id="set_" + "a" * 32,
            mode="main",
            platform="ozon",
            root=route.Path("unused"),
            references=[],
            outputs=[],
            created_at="2026-08-10T00:00:00+00:00",
        )

        guarded = route._generation_spec(job, spec)

        self.assertIn("俄语西里尔字母", guarded.prompt)
        self.assertIn("不新增营销文案", guarded.prompt)
        self.assertIn("不得预留给后端叠字", guarded.prompt)
        self.assertIn("数字、尺寸、容量", guarded.prompt)
        self.assertIn("无。不得新增任何营销标题", guarded.prompt)
        self.assertNotIn("主标题：Объём", guarded.prompt)

    def test_ozon_feature_prompt_contains_exact_approved_russian_copy(self) -> None:
        spec = route.SetOutputSpec(
            id="oz-feature",
            title="OZ-02 核心卖点",
            prompt="根据确认事实设计 Ozon 卖点图并保持商品身份完全一致。",
            aspect_ratio="3:4",
            headline="Объём 500 ml",
            subtitle="Точный объём указан на упаковке",
        )
        job = route._SetJob(
            job_id="set_" + "d" * 32,
            mode="main",
            platform="ozon",
            root=route.Path("unused"),
            references=[],
            outputs=[],
            created_at="2026-08-10T00:00:00+00:00",
        )

        guarded = route._generation_spec(job, spec)

        self.assertIn("主标题：Объём 500 ml", guarded.prompt)
        self.assertIn("副标题：Точный объём указан на упаковке", guarded.prompt)
        self.assertIn("不得翻译、改写、增删、遗漏", guarded.prompt)

    def test_ozon_qa_requests_exact_target_copy_comparison(self) -> None:
        captured: dict[str, object] = {}

        class FakeResponse:
            status_code = 200

            @staticmethod
            def json() -> dict[str, object]:
                return {
                    "choices": [
                        {
                            "message": {
                                "content": json.dumps(
                                    {
                                        "product_consistency": 100,
                                        "text_accuracy": 100,
                                        "style_consistency": 100,
                                        "decision": "pass",
                                        "issues": [],
                                    }
                                )
                            }
                        }
                    ]
                }

        class FakeSession:
            def __enter__(self) -> FakeSession:
                return self

            def __exit__(self, *_args: object) -> None:
                return None

            def post(self, *_args: object, **kwargs: object) -> FakeResponse:
                captured["payload"] = kwargs["json"]
                return FakeResponse()

        spec = route.SetOutputSpec(
            id="oz-feature",
            title="OZ-02 核心卖点",
            prompt="保持商品一致并精确绘制审核后的俄语文案。",
            aspect_ratio="1:1",
            headline="Объём 500 ml",
            subtitle="Точный объём указан на упаковке",
        )
        with patch.object(route, "make_session", return_value=FakeSession()):
            route._qa_with_mimo(
                api_key="mimo-key-123456",
                references=[(_png_bytes(), "image/png")],
                generated=_png_bytes(),
                spec=spec,
                platform="ozon",
            )

        payload = captured["payload"]
        assert isinstance(payload, dict)
        self.assertEqual(payload["thinking"], {"type": "disabled"})
        text = payload["messages"][0]["content"][0]["text"]  # type: ignore[index]
        self.assertIn("目标俄语主标题：Объём 500 ml", text)
        self.assertIn("目标俄语副标题：Точный объём указан на упаковке", text)
        self.assertIn("任何改写、翻译、增字、漏字", text)

    def test_platform_is_in_persisted_and_public_job_payloads(self) -> None:
        spec = route.SetOutputSpec(
            id="oz-feature",
            title="OZ-02 核心卖点",
            prompt="根据确认事实生成自然俄语卖点并保持商品身份完全一致。",
            aspect_ratio="1:1",
        )
        job = route._SetJob(
            job_id="set_" + "b" * 32,
            mode="main",
            platform="ozon",
            root=route.Path("unused"),
            references=[(_png_bytes(), "image/png")],
            outputs=[route._SetOutput(spec=spec, generation_prompt="IMG-2 实际收到的完整提示词")],
            created_at="2026-08-10T00:00:00+00:00",
        )

        self.assertEqual(route._job_payload(job)["platform"], "ozon")
        self.assertEqual(
            route._job_payload(job)["outputs"][0]["generation_prompt"],  # type: ignore[index]
            "IMG-2 实际收到的完整提示词",
        )
        public = route._job_out(job)
        self.assertEqual(public.platform, "ozon")
        self.assertEqual(public.outputs[0].prompt, "IMG-2 实际收到的完整提示词")

    def test_create_job_persists_and_reloads_nondefault_ozon_ratio(self) -> None:
        outputs = [
            {
                "id": "oz-main",
                "title": "OZ-01 标准首图",
                "prompt": "由 IMG-2 根据已确认的 500 ml 事实直接生成自然俄语成品文字。",
                "aspect_ratio": "3:4",
            }
        ]
        with tempfile.TemporaryDirectory() as tmp:
            with (
                patch.object(route, "imagegen_output_dir", return_value=Path(tmp)),
                patch.object(route, "_run_job", new=AsyncMock()),
            ):
                response = self.client.post(
                    "/api/set-generation/jobs",
                    data={
                        "api_key": "lingke-key-123456",
                        "mimo_api_key": "mimo-key-123456",
                        "mode": "main",
                        "platform": "ozon",
                        "outputs_json": json.dumps(outputs, ensure_ascii=False),
                        "resolution": "4K",
                        "quality": "high",
                    },
                    files={"images": ("product.png", _png_bytes(), "image/png")},
                )

            self.assertEqual(response.status_code, 202, response.text)
            body = response.json()
            self.assertEqual(body["platform"], "ozon")
            manifest = Path(tmp) / "sets" / body["job_id"] / "job.json"
            persisted = json.loads(manifest.read_text(encoding="utf-8"))
            self.assertEqual(persisted["platform"], "ozon")
            self.assertEqual(persisted["resolution"], "4K")
            self.assertEqual(persisted["outputs"][0]["spec"]["aspect_ratio"], "3:4")

            route._JOBS.pop(body["job_id"], None)
            with patch.object(route, "imagegen_output_dir", return_value=Path(tmp)):
                reloaded = route._load_job(body["job_id"])
            self.assertIsNotNone(reloaded)
            assert reloaded is not None
            self.assertEqual(reloaded.outputs[0].spec.aspect_ratio, "3:4")
            self.assertEqual(route._job_out(reloaded).outputs[0].aspect_ratio, "3:4")

    def test_create_ozon_job_rejects_chinese_mixed_into_approved_copy(self) -> None:
        outputs = [
            {
                "id": "oz-main",
                "title": "OZ-01 标准首图",
                "prompt": "生成白底商品首图，商品完整清晰居中，不添加营销文字。",
                "aspect_ratio": "3:4",
            },
            {
                "id": "oz-feature",
                "title": "OZ-02 核心卖点",
                "prompt": "生成一个已确认卖点，商品清晰可见且文案不遮挡商品。",
                "aspect_ratio": "3:4",
                "headline": "Жёлтая перчатка",
                "subtitle": "Жёлтая перчатка 分区设计 для очистки",
            },
        ]
        response = self.client.post(
            "/api/set-generation/jobs",
            data={
                "api_key": "lingke-key-123456",
                "mimo_api_key": "mimo-key-123456",
                "mode": "main",
                "platform": "ozon",
                "outputs_json": json.dumps(outputs, ensure_ascii=False),
            },
            files={"images": ("product.png", _png_bytes(), "image/png")},
        )

        self.assertEqual(response.status_code, 422, response.text)
        self.assertIn("含有中文字符", response.json()["detail"])

    def test_nondefault_ratio_reaches_img2_pixel_size_and_retry(self) -> None:
        spec = route.SetOutputSpec(
            id="oz-main",
            title="OZ-01 标准首图",
            prompt="根据已确认事实生成 Ozon 标准首图并保持商品身份完全一致。",
            aspect_ratio="3:4",
        )
        captured: dict[str, object] = {}

        class FakeAdapter:
            def generate(self, prompt: str, **kwargs: object) -> SimpleNamespace:
                captured["prompt"] = prompt
                captured.update(kwargs)
                return SimpleNamespace(images=[_png_bytes()])

        with patch.object(route, "UniversalImageGenerationAdapter") as adapter_factory:
            adapter_factory.return_value = FakeAdapter()
            route._generate_one(
                api_key="lingke-key-123456",
                references=[(_png_bytes(), "image/png")],
                spec=spec,
                resolution="4K",
                quality="high",
            )

        self.assertEqual(captured["size"], "3072x4096")
        self.assertEqual(captured["aspect_ratio"], "3:4")
        self.assertEqual(captured["resolution"], "4K")
        self.assertEqual(adapter_factory.call_args.kwargs["adapter"], "openai")

        with tempfile.TemporaryDirectory() as tmp:
            job = route._SetJob(
                job_id="set_" + "c" * 32,
                mode="main",
                platform="ozon",
                root=Path(tmp),
                references=[(_png_bytes(), "image/png")],
                outputs=[route._SetOutput(spec=spec)],
                created_at="2026-08-10T00:00:00+00:00",
                resolution="4K",
            )
            with patch.object(route, "_generate_one", return_value=_png_bytes()) as generate:
                asyncio.run(
                    route._run_retry(
                        job,
                        job.outputs[0],
                        api_key="lingke-key-123456",
                        mimo_api_key="",
                    )
                )

        retry_spec = generate.call_args.kwargs["spec"]
        self.assertEqual(retry_spec.aspect_ratio, "3:4")
        self.assertEqual(generate.call_args.kwargs["resolution"], "4K")
        self.assertEqual(job.outputs[0].generation_prompt, retry_spec.prompt)

    def test_provider_boolean_parser_handles_false_strings(self) -> None:
        self.assertIs(route._as_bool("false"), False)
        self.assertIs(route._as_bool("0"), False)
        self.assertIs(route._as_bool("true"), True)
        self.assertIsNone(route._as_bool("unknown"))

    def test_low_plan_match_forces_regeneration_even_when_provider_passes(self) -> None:
        output = route._SetOutput(
            spec=route.SetOutputSpec(
                id="oz-feature",
                title="核心卖点",
                prompt="x" * 20,
                aspect_ratio="1:1",
            )
        )

        route._apply_qa(
            output,
            {
                "decision": "pass",
                "plan_match": 42,
                "scene_present": True,
                "action_present": True,
                "issues": [],
            },
        )

        self.assertEqual(output.qa_decision, "regenerate")
        self.assertTrue(any("匹配度" in issue for issue in output.qa_issues))

    def test_missing_required_scene_and_action_force_regeneration(self) -> None:
        output = route._SetOutput(
            spec=route.SetOutputSpec(
                id="oz-hand-use",
                title="手部中景",
                prompt="x" * 20,
                aspect_ratio="1:1",
            )
        )

        route._apply_qa(
            output,
            {
                "decision": "pass",
                "plan_match": 90,
                "scene_present": "false",
                "action_present": "false",
                "issues": [],
            },
        )

        self.assertEqual(output.qa_decision, "regenerate")
        self.assertIs(output.camera_record["scene_present"], False)
        self.assertIs(output.camera_record["action_present"], False)
        self.assertTrue(any("目标场景" in issue for issue in output.qa_issues))
        self.assertTrue(any("目标动作" in issue for issue in output.qa_issues))


if __name__ == "__main__":
    unittest.main()
