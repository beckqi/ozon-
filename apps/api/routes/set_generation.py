"""Multi-reference e-commerce set generation with MiMo QA and IMG-2.

IMG-2 generates the complete visual and all visible copy in one pass. The
backend never draws or overlays text after generation. Ozon jobs ask IMG-2 to
render the exact review-approved Russian copy produced by MiMo from confirmed
facts; MiMo then performs post-generation text and product QA.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import re
import uuid
import zipfile
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, Field, ValidationError

from apps.api.lib.generation_jobs import imagegen_output_dir
from services.providers._http import make_session
from services.providers.image_generation import UniversalImageGenerationAdapter
from services.providers.openai_compatible import OpenAICompatibleAdapter

router = APIRouter(prefix="/api/set-generation", tags=["set-generation"])

_LINGKE_BASE_URL = "https://api.lk888.ai/api"
_IMAGE_MODEL = "gpt-image-2"
_MIMO_BASE_URL = "https://token-plan-cn.xiaomimimo.com/v1"
_MIMO_MODEL = "mimo-v2.5"
_MAX_IMAGE_BYTES = 10 * 1024 * 1024
_MAX_TOTAL_IMAGE_BYTES = 60 * 1024 * 1024
_MAX_REFERENCES = 12
_RUNNING_LIMIT = asyncio.Semaphore(2)
_JOB_ID_RE = re.compile(r"^set_[0-9a-f]{32}$")
_ANALYSIS_CACHE: OrderedDict[str, dict[str, object]] = OrderedDict()
_ANALYSIS_CACHE_LIMIT = 96
_OUTPUT_PIXEL_SIZES: dict[str, dict[str, str]] = {
    "1K": {
        "1:1": "1024x1024",
        "2:3": "672x1008",
        "3:4": "768x1024",
        "9:16": "576x1024",
    },
    "2K": {
        "1:1": "2048x2048",
        "2:3": "1344x2016",
        "3:4": "1536x2048",
        "9:16": "1152x2048",
    },
    "4K": {
        "1:1": "4096x4096",
        "2:3": "2688x4032",
        "3:4": "3072x4096",
        "9:16": "2304x4096",
    },
}


class SetOutputSpec(BaseModel):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    title: str = Field(min_length=1, max_length=120)
    prompt: str = Field(min_length=20, max_length=8_000)
    aspect_ratio: Literal["1:1", "2:3", "3:4", "9:16"]
    headline: str = Field(default="", max_length=80)
    subtitle: str = Field(default="", max_length=160)
    # 1-based indexes into the uploaded references.  Keeping this optional
    # preserves older clients while allowing the workbench to select evidence
    # per page instead of blindly giving every image to every generation.
    reference_indices: list[int] = Field(default_factory=list, max_length=_MAX_REFERENCES)
    # A durable, UI-readable description of the actual visual plan used for
    # this output.  It is intentionally JSON-shaped but schema-light so new
    # clients can add camera details without invalidating saved jobs.
    camera_record: dict[str, object] = Field(default_factory=dict)


class ReferenceMeta(BaseModel):
    """Purpose supplied by the workbench for one uploaded image."""

    filename: str = Field(default="", max_length=255)
    purpose: Literal[
        "anchor", "front", "back", "side", "overall", "detail", "material",
        "package", "accessory", "scene", "dimension", "other"
    ] = "other"


class SetOutputOut(BaseModel):
    id: str
    title: str
    aspect_ratio: Literal["1:1", "2:3", "3:4", "9:16"]
    prompt: str
    status: Literal["queued", "running", "succeeded", "failed"]
    image_url: str | None = None
    error: str | None = None
    attempts: int = 0
    qa_decision: Literal["pass", "review", "regenerate"] | None = None
    product_consistency: int | None = Field(default=None, ge=0, le=100)
    text_accuracy: int | None = Field(default=None, ge=0, le=100)
    style_consistency: int | None = Field(default=None, ge=0, le=100)
    qa_issues: list[str] = Field(default_factory=list)
    qa_error: str | None = None
    failure_category: str | None = None
    reference_indices: list[int] = Field(default_factory=list)
    reference_purposes: list[str] = Field(default_factory=list)
    camera_record: dict[str, object] = Field(default_factory=dict)


class SetJobOut(BaseModel):
    job_id: str
    mode: Literal["main", "detail"]
    platform: Literal["pinduoduo", "ozon"]
    status: Literal["queued", "running", "paused", "succeeded", "partial", "failed"]
    progress: int = Field(ge=0, le=100)
    reference_count: int
    outputs: list[SetOutputOut]
    created_at: str
    archive_url: str | None = None
    error: str | None = None


class SetAnalysisOut(BaseModel):
    product_name: str = ""
    brand: str = ""
    category: str = ""
    brand_color: str = ""
    selling_points: list[str] = Field(default_factory=list)
    evidence: list[str] = Field(default_factory=list)
    reference_views: list[dict[str, object]] = Field(default_factory=list)
    copy_suggestions: dict[str, CopySuggestion] = Field(default_factory=dict)
    recommended_style_id: str = ""
    recommended_style_reason: str = ""
    analyzed_images: int


class CopyPlanItem(BaseModel):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    title: str = Field(min_length=1, max_length=120)
    description: str = Field(min_length=1, max_length=500)


class StyleOption(BaseModel):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    label: str = Field(min_length=1, max_length=80)
    description: str = Field(min_length=1, max_length=300)
    direction: str = Field(min_length=1, max_length=2_000)


class CopySuggestion(BaseModel):
    headline: str = Field(min_length=2, max_length=80)
    subtitle: str = Field(min_length=4, max_length=160)
    # Review-only Chinese meanings for Ozon Russian copy.  These values are
    # never included in IMG-2 prompts or drawn into the generated image.
    headline_zh: str = Field(default="", max_length=120)
    subtitle_zh: str = Field(default="", max_length=240)


_CJK_TEXT_RE = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]")
_CYRILLIC_TEXT_RE = re.compile(r"[\u0400-\u04ff]")
_RUSSIAN_UNCONFIRMED_RE = re.compile(
    r"\b(?:не\s+(?:подтвержд\w*|указан\w*|извест\w*|предоставлен\w*)|"
    r"нет\s+(?:данных|информации)|отсутству\w*|неизвест\w*)\b",
    flags=re.IGNORECASE,
)
_CHINESE_UNCONFIRMED_RE = re.compile(r"(?:未确认|未提供|无法确认|无数据|信息缺失|未知)")
_UNCONFIRMED_SELLING_POINT_RE = re.compile(
    r"(?:防刮|无划痕|去污|抗菌|超强清洁)",
    flags=re.IGNORECASE,
)


def _ozon_russian_copy_problem(copy: CopySuggestion) -> str | None:
    """Reject mixed-language copy before it can be sent to IMG-2.

    Model names, dimensions and abbreviations can legitimately contain Latin
    letters or digits, but every Ozon headline/subtitle must contain Russian
    Cyrillic and must never contain Chinese characters.  The Chinese fields are
    review-only and are intentionally excluded from this check.
    """

    for field_name, value in (("主标题", copy.headline), ("副标题", copy.subtitle)):
        if _CJK_TEXT_RE.search(value):
            return f"{field_name}含有中文字符：{value}"
        if not _CYRILLIC_TEXT_RE.search(value):
            return f"{field_name}不含俄语西里尔字母：{value}"
        if _RUSSIAN_UNCONFIRMED_RE.search(value):
            return f"{field_name}描述资料未确认，不能作为商品文案：{value}"
    if _CHINESE_UNCONFIRMED_RE.search(copy.headline_zh) or _CHINESE_UNCONFIRMED_RE.search(
        copy.subtitle_zh
    ):
        return "中文释义表达资料未确认，不能作为商品文案"
    return None


def _ozon_output_copy_problem(spec: SetOutputSpec) -> str | None:
    if spec.id == "oz-main":
        return "标准首图不能包含新增营销文案" if spec.headline or spec.subtitle else None
    if not spec.headline or not spec.subtitle:
        return "缺少已审核的俄语主标题或副标题"
    return _ozon_russian_copy_problem(
        CopySuggestion(headline=spec.headline, subtitle=spec.subtitle)
    )


SetAnalysisOut.model_rebuild()


@dataclass(slots=True)
class _SetOutput:
    spec: SetOutputSpec
    # The final prompt can differ from the planned prompt when platform policy
    # or an automatic QA retry adds instructions.  Keep it per output so the
    # result screen can show exactly what IMG-2 received.
    generation_prompt: str = ""
    status: str = "queued"
    path: Path | None = None
    error: str | None = None
    attempts: int = 0
    qa_decision: str | None = None
    product_consistency: int | None = None
    text_accuracy: int | None = None
    style_consistency: int | None = None
    qa_issues: list[str] = field(default_factory=list)
    qa_error: str | None = None
    failure_category: str | None = None
    reference_indices: list[int] = field(default_factory=list)
    camera_record: dict[str, object] = field(default_factory=dict)


@dataclass(slots=True)
class _SetJob:
    job_id: str
    mode: Literal["main", "detail"]
    root: Path
    references: list[tuple[bytes, str]]
    outputs: list[_SetOutput]
    created_at: str
    reference_purposes: list[str] = field(default_factory=list)
    platform: Literal["pinduoduo", "ozon"] = "pinduoduo"
    resolution: str = "2K"
    quality: str = "high"
    status: str = "queued"
    progress: int = 5
    error: str | None = None
    pause_requested: bool = False
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


_JOBS: dict[str, _SetJob] = {}
_TASKS: dict[str, asyncio.Task[None]] = {}

_ANALYSIS_PROMPT = """你是电商产品图片分析专家。
只根据当前图片中可见的产品本体、包装文字、Logo、设计细节和标注信息提取事实。
严禁依据常识补充或编造。
用户补充信息中的“候选卖点”只是待核验的线索，不是已经确认的事实。
请逐条核对图片、包装文字和可见结构；只有被直接支持的候选卖点，才可写入 selling_points；
无法支持、只靠常识推断或属于夸大功效的候选卖点，绝不能写入 selling_points，
并在 evidence 中明确写“未确认：<原候选卖点>”。
尤其不得自动添加“防刮、无划痕、去污、抗菌、超强清洁”等未被证据支持的功效。
返回严格 JSON，不要 Markdown：
{
  "product_name": "无法确认则为空字符串",
  "brand": "无法确认则为空字符串",
  "category": "无法确认则为空字符串",
  "brand_color": "可见主色的 #RRGGBB，无法确认则为空字符串",
  "visible_view": "front、back、side、top、bottom、detail、package、scene 或 unknown",
  "view_confidence": 0到100的整数,
  "visible_features": ["该图片直接可见的结构、颜色、材质或包装特征"],
  "selling_points": ["只写当前图片能够直接证明的简短卖点"],
  "evidence": ["每条证据说明当前图片中具体看到了什么"]
}
包装上看不到的信息不要推测。功效、认证、尺寸、材质无法确认时不要输出。"""

_QA_PROMPT = """你是电商图片质检员。
前面的图片是原始商品参考图，最后一张是 IMG-2 生成图。
请核对商品外形、包装结构、Logo位置、配色和可见包装元素是否一致。
检查生成图内中文是否清晰、准确、有无乱码错字，并判断版式是否符合设计要求。
只返回严格 JSON，不要 Markdown：
{
  "product_consistency": 0到100的整数,
  "text_accuracy": 0到100的整数,
  "style_consistency": 0到100的整数,
  "actual_view": "front、back、side、top、macro、wide、steps 或 unknown",
  "actual_shot_size": "wide、medium、close、macro 或 unknown",
  "scene_present": true或false,
  "action_present": true或false,
  "plan_match": 0到100的整数,
  "decision": "pass、review 或 regenerate",
  "issues": ["具体且可执行的问题"]
}
判定规则：商品身份明显变化，或主标题/副标题出现错字乱码时用 regenerate。
目标视角、景别、场景或动作与设计要求明显不符时也必须用 regenerate。
轻微版式问题用 review；没有明显问题用 pass。"""

_COPY_PROMPT = """你是资深电商文案策划。请只根据给出的、已由图片验证的商品信息，
为每个页面生成一组适合直接印在详情页或主图上的中文文案。

必须遵守：
1. 不得使用“产品核心价值、一屏说清、为更好的体验而来、新品主推”等空泛模板话。
2. 每一屏的主标题必须直接对应该屏类型和至少一个可验证卖点；副标题补充具体可验证细节。
3. 禁止新增图片中没有依据的功效、材质、参数、认证、品牌或夸张承诺。
4. 主标题 4 到 12 个汉字，副标题 8 到 24 个汉字；不要标点结尾，不要引号。
5. 首屏要形成产品第一记忆，卖点页只讲一个卖点，参数页没有可靠参数时改为“可见结构与细节”。

只返回严格 JSON，不要 Markdown：
{
  "copies": [
    {"id": "页面ID", "headline": "主标题", "subtitle": "副标题"}
  ]
}"""

_OZON_COPY_PROMPT = """Ты — редактор товарных карточек Ozon.
На основе только подтверждённых фактов и видимых доказательств создай для каждой страницы
короткий заголовок и подзаголовок на естественном русском языке (кириллица).

Обязательные правила:
1. Не придумывай свойства, материал, состав, размеры, сертификаты, совместимость, эффект,
   комплектацию, цену, скидку, рейтинг, гарантию или другие неподтверждённые сведения.
2. Бренд, модель, артикул, числа, размеры, объём, вес, количество и единицы измерения
   переноси из подтверждённых данных точно, без перевода, округления или изменения.
3. Заголовок: 2–6 слов, не более 60 символов. Подзаголовок: 4–14 слов,
   не более 140 символов. Без кавычек и точки в конце.
4. Каждая пара должна соответствовать роли страницы и сообщать только один ясный факт.
5. Пиши нативно по-русски. Не используй китайский текст, транслит, шаблонные обещания,
   превосходную степень и абсолютные утверждения.
6. Страница oz-main не должна получать рекламный текст и не будет передана в этот список.
7. Для каждой русской пары также дай точный естественный перевод на китайский язык в полях
   headline_zh и subtitle_zh. Китайский перевод нужен только оператору для проверки смысла:
   он не должен попадать на изображение и не является дополнительной рекламной фразой.
8. Никогда не пиши, что сведения не подтверждены, не указаны, отсутствуют или неизвестны.
   Если для страницы спецификаций нет подтверждённых чисел, опиши только видимую конструкцию,
   фактуру, форму или способ использования, который прямо подтверждён изображениями.

Верни только строгий JSON без Markdown:
{
  "copies": [
    {
      "id": "ID страницы",
      "headline": "Русский заголовок",
      "subtitle": "Русский подзаголовок",
      "headline_zh": "中文主标题释义",
      "subtitle_zh": "中文副标题释义"
    }
  ]
}"""

_OZON_STYLE_RECOMMENDATION_PROMPT = """Ты — арт-директор товарных карточек Ozon.
По подтверждённым фактам о товаре выбери один подходящий визуальный стиль только из списка
заранее заданных стилей. Оцени товарную категорию, форму, материал, сценарий использования,
визуальную сложность и читаемость на мобильном экране.

Правила:
1. Не придумывай новый стиль и не меняй id — выбери ровно один id из списка.
2. Не выбирай стиль только потому, что он "премиальный"; стиль должен помогать увидеть товар.
3. Для сложного устройства приоритетны ясность конструкции и нейтральный/технологичный стиль;
   для домашнего товара — тёплая жизненная сцена, если это подтверждено товаром;
   для компактных товаров с фактурой — чистый или редакционный стиль.
4. Причина — коротко на китайском, максимум 60 иероглифов, только про визуальную подачу.

Верни только JSON без Markdown:
{"style_id":"一个候选 ID", "reason":"中文推荐理由"}"""

_OZON_GENERATION_POLICY = """
【Ozon 俄语成图强制规则】
1. 这是 Ozon 商品卡片图片。所有画面内的新增营销文字必须由 IMG-2
在本次生成中直接绘制为自然、简洁、易读的俄语西里尔字母；不得生成中文营销文字，
不得预留给后端叠字。
2. 必须逐字绘制任务提示词中“必须精确绘制的俄语文案”所给出的主标题和副标题。
不得翻译、改写、增删、概括或另加文字。品牌、型号、数字、尺寸、容量、重量、数量、
单位、材质、成分、适配型号和包装清单必须与已确认信息完全一致。
3. 每张图最多 3 个文字信息块，标题尽量不超过 6 个俄语单词；禁止乱码、伪字母、中俄混排和文字裁切。
4. 不得虚构材质、认证、功效、承重、防水、兼容性、价格、折扣、排名、售后承诺，
也不得新增未在参考图/已确认信息中得到支持的任何事实。
5. 商品始终是视觉中心，不得改款、改色、重绘包装、移动 Logo，不得增减部件、配件或包装数量。
"""

_OZON_QA_PROMPT = """
这是 Ozon 俄语商品图质检。前面是原始商品参考图，最后一张是 IMG-2 生成图。
请检查：
- 商品外形、包装、Logo 位置、配色、部件和数量是否与参考图一致；
- 新增可见文案是否为清晰、自然、易读的俄语西里尔字母，
  是否出现中文营销文字、乱码、伪字母、漏字、裁切或无关文字；
- 必须把生成图逐字对照下方“目标俄语主标题/副标题”；任何改写、翻译、增字、漏字、
  拼写、大小写、数字、标点或单位不一致都属于文字错误；
- 图中的品牌、型号、数字、尺寸、容量、重量、数量和单位是否与设计要求逐字一致；
- 是否出现未经证实的功效、材质、认证、兼容性、促销、价格或绝对化承诺。
- 实际视角、景别、商品占比、场景和动作是否符合设计要求；背面页不得退回正面，
  微距页不得变成完整商品，远景页不得变成居中棚拍，步骤页必须有不同连续动作。
只返回严格 JSON，不要 Markdown：
{
  "product_consistency": 0到100的整数,
  "text_accuracy": 0到100的整数,
  "style_consistency": 0到100的整数,
  "actual_view": "front、back、side、top、macro、wide、steps 或 unknown",
  "actual_shot_size": "wide、medium、close、macro 或 unknown",
  "scene_present": true或false,
  "action_present": true或false,
  "plan_match": 0到100的整数,
  "decision": "pass、review 或 regenerate",
  "issues": ["具体且可执行的俄语成图修正指令"]
}
商品身份变化、中文/乱码/明显非俄语文案、目标俄语文案不完全一致、
或任何数字型号错误必须判定 regenerate。目标视角、景别、场景或动作明显不符也必须判定 regenerate。
oz-main 没有目标文案，出现任何新增营销文字也必须 regenerate。
"""


def _parse_json_object(raw: object, error_message: str) -> dict[str, object]:
    """Parse JSON returned by OpenAI-compatible providers defensively.

    MiMo normally honours ``response_format=json_object``, but compatible
    gateways may wrap the object in a Markdown fence, prepend a short natural
    language sentence, or return OpenAI content parts instead of one string.
    Accept those transport variants while still requiring the final value to be
    a JSON object.
    """

    if isinstance(raw, dict):
        return raw

    def content_text(value: object) -> str:
        if isinstance(value, str):
            return value
        if isinstance(value, list):
            return "".join(content_text(item) for item in value)
        if isinstance(value, dict):
            text = value.get("text")
            if isinstance(text, str):
                return text
            for key in ("content", "output_text"):
                nested = value.get(key)
                if nested is not None:
                    return content_text(nested)
        return ""

    clean = content_text(raw).lstrip("\ufeff").strip()
    fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", clean, flags=re.DOTALL | re.IGNORECASE)
    if fenced:
        clean = fenced.group(1).strip()

    decoder = json.JSONDecoder()
    candidates = [0, *(index for index, char in enumerate(clean) if char == "{")]
    for index in candidates:
        try:
            value, _ = decoder.raw_decode(clean[index:])
        except json.JSONDecodeError:
            continue
        if isinstance(value, dict):
            return value
    raise RuntimeError(error_message)


def _as_clean_text(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def _as_clean_texts(value: object) -> list[str]:
    if not isinstance(value, list):
        return []
    return [item.strip() for item in value if isinstance(item, str) and item.strip()]


def _cached_image_analysis(image: bytes) -> dict[str, object] | None:
    key = hashlib.sha256(image).hexdigest()
    result = _ANALYSIS_CACHE.get(key)
    if result is not None:
        _ANALYSIS_CACHE.move_to_end(key)
        return result.copy()
    return None


def _cache_image_analysis(image: bytes, result: dict[str, object]) -> None:
    key = hashlib.sha256(image).hexdigest()
    _ANALYSIS_CACHE[key] = result.copy()
    _ANALYSIS_CACHE.move_to_end(key)
    while len(_ANALYSIS_CACHE) > _ANALYSIS_CACHE_LIMIT:
        _ANALYSIS_CACHE.popitem(last=False)


def _safe_filename(value: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "-", value).strip(" .")
    return cleaned[:80] or "image"


def _score(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return max(0, min(100, int(value)))
    return None


def _as_bool(value: object) -> bool | None:
    """Parse provider booleans without treating the string ``false`` as truthy."""
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and value in {0, 1}:
        return bool(value)
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in {"true", "1", "yes", "是", "有"}:
            return True
        if normalized in {"false", "0", "no", "否", "无"}:
            return False
    return None


def _analyze_one_with_mimo(
    *,
    api_key: str,
    image: bytes,
    description: str,
    index: int,
    thinking_enabled: bool = False,
) -> dict[str, object]:
    adapter = OpenAICompatibleAdapter(
        base_url=_MIMO_BASE_URL,
        api_key_env="MIMO_API_KEY",
        api_key=api_key,
        model=_MIMO_MODEL,
        role="vision",
        provider_alias="mimo-token-plan",
        timeout=120.0,
    )
    response = adapter.analyze(
        image,
        (
            f"{_ANALYSIS_PROMPT}\n\n这是多角度素材中的第 {index + 1} 张。"
            f"用户补充信息：{description or '无'}"
        ),
        tool_use=False,
        response_format={"type": "json_object"},
        # MiMo V2.5 enables reasoning by default. Its reasoning tokens count
        # against max_completion_tokens, so the default fast path disables it.
        thinking={"type": "enabled" if thinking_enabled else "disabled"},
        max_completion_tokens=12_000 if thinking_enabled else 2_000,
    )
    return _parse_json_object(response.text or "", "MiMo 未返回有效的产品识别 JSON")


def _recommend_ozon_visual_style(
    *,
    api_key: str,
    product_name: str,
    brand: str,
    category: str,
    selling_points: list[str],
    evidence: list[str],
    styles: list[StyleOption],
) -> tuple[str, str]:
    """Choose from user-visible style presets; never invent a style id."""
    candidates = [style.model_dump() for style in styles]
    payload = {
        "model": _MIMO_MODEL,
        "messages": [
            {
                "role": "user",
                "content": (
                    f"{_OZON_STYLE_RECOMMENDATION_PROMPT}\n\n"
                    "Подтверждённые сведения о товаре:\n"
                    + json.dumps(
                        {
                            "product_name": product_name,
                            "brand": brand,
                            "category": category,
                            "selling_points": selling_points,
                            "evidence": evidence,
                            "style_candidates": candidates,
                        },
                        ensure_ascii=False,
                    )
                ),
            }
        ],
        "response_format": {"type": "json_object"},
        "thinking": {"type": "disabled"},
        "max_completion_tokens": 1_500,
    }
    with make_session(timeout=90.0, max_retries=2) as session:
        response = session.post(
            f"{_MIMO_BASE_URL}/chat/completions",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json=payload,
        )
    if response.status_code >= 400:
        raise RuntimeError(f"MiMo 风格推荐请求失败（HTTP {response.status_code}）")
    try:
        message = response.json()["choices"][0]["message"]
        raw = message.get("content") or message.get("output_text") or message.get("text")
    except (KeyError, IndexError, TypeError) as exc:
        raise RuntimeError("MiMo 风格推荐返回格式不正确") from exc
    result = _parse_json_object(raw, "MiMo 未返回有效的风格推荐 JSON")
    style_id = _as_clean_text(result.get("style_id"))
    if style_id not in {style.id for style in styles}:
        raise RuntimeError("MiMo 返回了预设列表之外的风格")
    return style_id, _as_clean_text(result.get("reason"))[:120]


def _generate_copy_suggestions(
    *,
    api_key: str,
    product_name: str,
    brand: str,
    category: str,
    selling_points: list[str],
    evidence: list[str],
    plan: list[CopyPlanItem],
    copy_prompt: str = _COPY_PROMPT,
    thinking_enabled: bool = False,
) -> dict[str, CopySuggestion]:
    context = {
        "product_name": product_name,
        "brand": brand,
        "category": category,
        "selling_points": selling_points,
        "evidence": evidence,
        "pages": [item.model_dump() for item in plan],
    }
    payload = {
        "model": _MIMO_MODEL,
        "messages": [
            {
                "role": "user",
                "content": (
                    f"{copy_prompt}\n\n已验证商品信息与页面计划：\n"
                    f"{json.dumps(context, ensure_ascii=False)}"
                ),
            }
        ],
        "response_format": {"type": "json_object"},
        "thinking": {"type": "enabled" if thinking_enabled else "disabled"},
        # Russian copy needs a final JSON object after the reasoning trace. A
        # smaller limit can be exhausted by the trace and leave content empty.
        "max_completion_tokens": 16_000 if thinking_enabled else 2_000,
    }
    with make_session(timeout=120.0, max_retries=2) as session:
        response = session.post(
            f"{_MIMO_BASE_URL}/chat/completions",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json=payload,
        )
    if response.status_code >= 400:
        raise RuntimeError(f"MiMo 文案生成请求失败（HTTP {response.status_code}）")
    body = response.json()
    try:
        message = body["choices"][0]["message"]
        raw = message.get("content") or message.get("output_text") or message.get("text")
    except (KeyError, IndexError, TypeError) as exc:
        raise RuntimeError("MiMo 文案生成返回格式不正确") from exc
    try:
        result = _parse_json_object(raw, "MiMo 未返回有效的文案 JSON")
    except RuntimeError:
        if not thinking_enabled:
            raise
        # A gateway can finish its hidden reasoning without emitting content.
        # Retry once in the fast JSON-only mode instead of discarding a whole
        # Ozon analysis. Product recognition already used deep thinking above.
        fallback_payload = {
            **payload,
            "thinking": {"type": "disabled"},
            "max_completion_tokens": 2_000,
        }
        with make_session(timeout=120.0, max_retries=2) as session:
            fallback_response = session.post(
                f"{_MIMO_BASE_URL}/chat/completions",
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json=fallback_payload,
            )
        if fallback_response.status_code >= 400:
            raise RuntimeError(
                f"MiMo 文案生成回退请求失败（HTTP {fallback_response.status_code}）"
            ) from None
        try:
            fallback_message = fallback_response.json()["choices"][0]["message"]
            fallback_raw = (
                fallback_message.get("content")
                or fallback_message.get("output_text")
                or fallback_message.get("text")
            )
        except (KeyError, IndexError, TypeError) as exc:
            raise RuntimeError("MiMo 文案生成回退返回格式不正确") from exc
        result = _parse_json_object(fallback_raw, "MiMo 未返回有效的文案 JSON")
    raw_copies = result.get("copies")
    if not isinstance(raw_copies, list):
        raise RuntimeError("MiMo 文案生成缺少 copies")
    allowed_ids = {item.id for item in plan}
    suggestions: dict[str, CopySuggestion] = {}
    for item in raw_copies:
        if not isinstance(item, dict) or item.get("id") not in allowed_ids:
            continue
        try:
            suggestion = CopySuggestion.model_validate(item)
        except ValidationError:
            continue
        suggestions[str(item["id"])] = suggestion
    if len(suggestions) != len(plan):
        missing = [item.title for item in plan if item.id not in suggestions]
        raise RuntimeError(f"MiMo 未生成完整页面文案：{'、'.join(missing)}")
    return suggestions


def _generate_ozon_copy_suggestions(
    *,
    api_key: str,
    product_name: str,
    brand: str,
    category: str,
    selling_points: list[str],
    evidence: list[str],
    plan: list[CopyPlanItem],
    thinking_enabled: bool = False,
) -> dict[str, CopySuggestion]:
    """Generate reviewable Russian copy without using the Chinese copy prompt."""
    def generate(copy_prompt: str) -> dict[str, CopySuggestion]:
        return _generate_copy_suggestions(
            api_key=api_key,
            product_name=product_name,
            brand=brand,
            category=category,
            selling_points=selling_points,
            evidence=evidence,
            plan=plan,
            copy_prompt=copy_prompt,
            thinking_enabled=thinking_enabled,
        )

    suggestions = generate(_OZON_COPY_PROMPT)
    missing_translation = [
        item.id
        for item in plan
        if not suggestions[item.id].headline_zh.strip()
        or not suggestions[item.id].subtitle_zh.strip()
    ]
    if missing_translation:
        raise RuntimeError("MiMo 未返回完整的俄语中文释义")
    invalid_copy = [
        f"{item.title}：{problem}"
        for item in plan
        if (problem := _ozon_russian_copy_problem(suggestions[item.id])) is not None
    ]
    if invalid_copy:
        suggestions = generate(
            _OZON_COPY_PROMPT
            + "\n\n上一版文案不合格。现在必须重新输出全部页面："
            "headline 和 subtitle 只能写自然俄语西里尔字母（保留已确认的品牌、型号、数字和单位），"
            "绝对不要写中文，也不要提及资料未确认、缺少数据或无法判断；"
            "中文释义只能放在 headline_zh 和 subtitle_zh 字段。"
        )
        invalid_copy = [
            f"{item.title}：{problem}"
            for item in plan
            if (problem := _ozon_russian_copy_problem(suggestions[item.id])) is not None
        ]
    if invalid_copy:
        raise RuntimeError(
            "MiMo 返回的俄语文案不合格，请重新生成：" + "；".join(invalid_copy)
        )
    return suggestions


def _data_url(data: bytes, mime: str) -> str:
    return f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"


def _references_for_output(
    job: _SetJob, output: _SetOutput
) -> tuple[list[tuple[bytes, str]], list[int]]:
    """Select a small, evidence-relevant reference set for one page.

    An explicit client selection wins.  Otherwise page roles select their
    matching tagged proof plus an anchor/overall image; this keeps IMG-2 and
    MiMo QA grounded in the same images.  Five is an explicit API payload cap,
    not an accidental ``[:3]`` truncation.
    """
    count = len(job.references)
    explicit = [index for index in output.spec.reference_indices if 1 <= index <= count]
    if explicit:
        indices = list(dict.fromkeys(explicit))
    else:
        page = output.spec.id
        preferred: tuple[str, ...] = (
            ("dimension", "detail", "anchor", "overall")
            if "spec" in page or page in {"specification", "parameters"}
            else ("back", "side", "anchor", "overall")
            if "back" in page
            else ("material", "detail", "back", "front", "anchor")
            if any(token in page for token in ("detail", "material", "craft"))
            else ("front", "back", "side", "anchor", "overall")
            if "multiview" in page or "multi-view" in page
            else ("package", "accessory", "anchor", "overall")
            if "package" in page
            else ("scene", "front", "back", "anchor", "overall")
            if any(token in page for token in ("lifestyle", "scene", "how-to", "howto", "hand"))
            else ("front", "anchor", "overall", "side", "detail", "package")
        )
        indices = []
        for purpose in preferred:
            indices.extend(
                index
                for index, tagged in enumerate(job.reference_purposes, start=1)
                if tagged == purpose and index not in indices
            )
        if not indices:
            indices = list(range(1, count + 1))
    indices = indices[:5]
    return [job.references[index - 1] for index in indices], indices


def _failure_category(error: object) -> str:
    text = str(error).lower()
    if any(word in text for word in ("reference", "image", "图片", "图像", "素材")):
        return "reference"
    if any(word in text for word in ("russian", "俄语", "copy", "文案", "文字", "json")):
        return "copy"
    if any(word in text for word in ("consistency", "identity", "一致", "商品")):
        return "consistency"
    if any(word in text for word in ("qa", "quality", "质检")):
        return "quality"
    if any(word in text for word in ("http", "api", "timeout", "连接", "fetch")):
        return "api"
    return "unknown"


def _qa_with_mimo(
    *,
    api_key: str,
    references: list[tuple[bytes, str]],
    generated: bytes,
    spec: SetOutputSpec,
    platform: Literal["pinduoduo", "ozon"] = "pinduoduo",
    previous_generated: list[bytes] | None = None,
) -> dict[str, object]:
    qa_prompt = _OZON_QA_PROMPT if platform == "ozon" else _QA_PROMPT
    content: list[dict[str, object]] = [
        {
            "type": "text",
            "text": (
                f"{qa_prompt}\n\n本屏名称：{spec.title}"
                f"\n目标俄语主标题：{spec.headline or '无（不得新增营销文字）'}"
                f"\n目标俄语副标题：{spec.subtitle or '无（不得新增营销文字）'}"
                f"\n结构化镜头计划：{json.dumps(spec.camera_record, ensure_ascii=False)}"
                f"\n设计要求：{spec.prompt}"
            ),
        }
    ]
    # These are the references selected for this page.  Do not silently take
    # the first three uploads: that used to omit later material/package proof.
    # MiMo accepts a bounded vision payload, so the caller selects at most five
    # relevant images and the prompt explicitly states that policy.
    content[0]["text"] += (
        f"\n本页质检使用 {len(references)} 张与页面角色相关的参考图（按重要性排序）。"
    )
    for data, mime in references:
        content.append({"type": "image_url", "image_url": {"url": _data_url(data, mime)}})
    previous_generated = previous_generated or []
    if previous_generated:
        content[0]["text"] += (
            f"\n随后 {len(previous_generated)} 张是本套图此前已生成页面；"
            "请检查当前图是否重复其视角、景别、主体位置和构图。"
            "背景不同但镜头与商品姿态相同，仍视为重复并判定 regenerate。"
        )
        for prior in previous_generated:
            content.append(
                {"type": "image_url", "image_url": {"url": _data_url(prior, "image/png")}}
            )
    content.append(
        {"type": "image_url", "image_url": {"url": _data_url(generated, "image/png")}}
    )
    payload = {
        "model": _MIMO_MODEL,
        "messages": [{"role": "user", "content": content}],
        "response_format": {"type": "json_object"},
        "thinking": {"type": "disabled"},
        "max_completion_tokens": 2_000,
    }
    with make_session(timeout=180.0, max_retries=2) as session:
        response = session.post(
            f"{_MIMO_BASE_URL}/chat/completions",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json=payload,
        )
    if response.status_code >= 400:
        raise RuntimeError(f"MiMo 质检请求失败（HTTP {response.status_code}）")
    body = response.json()
    try:
        raw = body["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise RuntimeError("MiMo 质检返回格式不正确") from exc
    if isinstance(raw, list):
        raw = "".join(
            str(item.get("text", ""))
            for item in raw
            if isinstance(item, dict) and item.get("type") == "text"
        )
    return _parse_json_object(str(raw), "MiMo 未返回有效的质检 JSON")


def _mime_for_upload(upload: UploadFile) -> str:
    mime = (upload.content_type or "").lower()
    if mime not in {"image/png", "image/jpeg", "image/webp"}:
        raise HTTPException(status_code=415, detail="仅支持 JPG、PNG、WebP 产品图片")
    return mime


def _extension_for_mime(mime: str) -> str:
    return {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}[mime]


def _mime_for_path(path: Path) -> str:
    mime_types = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
    }
    return mime_types[path.suffix.lower()]


def _save_png(image_bytes: bytes, path: Path) -> None:
    try:
        with Image.open(io.BytesIO(image_bytes)) as image:
            image.load()
            if image.mode not in {"RGB", "RGBA"}:
                image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
            path.parent.mkdir(parents=True, exist_ok=True)
            image.save(path, format="PNG", optimize=True)
    except (UnidentifiedImageError, OSError) as exc:
        raise RuntimeError("灵客 IMG-2 返回了无法读取的图片") from exc


def _job_payload(job: _SetJob) -> dict[str, object]:
    return {
        "job_id": job.job_id,
        "mode": job.mode,
        "platform": job.platform,
        "status": job.status,
        "progress": job.progress,
        "created_at": job.created_at,
        "resolution": job.resolution,
        "quality": job.quality,
        "reference_purposes": job.reference_purposes,
        "error": job.error,
        "pause_requested": job.pause_requested,
        "outputs": [
            {
                "spec": output.spec.model_dump(),
                "generation_prompt": output.generation_prompt,
                "status": output.status,
                "path": output.path.name if output.path else None,
                "error": output.error,
                "attempts": output.attempts,
                "qa_decision": output.qa_decision,
                "product_consistency": output.product_consistency,
                "text_accuracy": output.text_accuracy,
                "style_consistency": output.style_consistency,
                "qa_issues": output.qa_issues,
                "qa_error": output.qa_error,
                "failure_category": output.failure_category,
                "reference_indices": output.reference_indices,
                "camera_record": output.camera_record,
            }
            for output in job.outputs
        ],
    }


def _persist_job(job: _SetJob) -> None:
    job.root.mkdir(parents=True, exist_ok=True)
    destination = job.root / "job.json"
    temporary = job.root / "job.json.tmp"
    temporary.write_text(
        json.dumps(_job_payload(job), ensure_ascii=False, indent=2), encoding="utf-8"
    )
    temporary.replace(destination)


def _job_root(job_id: str) -> Path:
    if not _JOB_ID_RE.fullmatch(job_id):
        raise HTTPException(status_code=404, detail="套图任务不存在")
    return imagegen_output_dir() / "sets" / job_id


def _load_job(job_id: str) -> _SetJob | None:
    cached = _JOBS.get(job_id)
    if cached is not None:
        return cached
    root = _job_root(job_id)
    manifest = root / "job.json"
    if not manifest.is_file():
        return None
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
        source_paths = sorted((root / "sources").glob("reference-*"))
        references = [(path.read_bytes(), _mime_for_path(path)) for path in source_paths]
        outputs: list[_SetOutput] = []
        for item in data["outputs"]:
            saved_name = item.get("path")
            output_path = root / "outputs" / saved_name if saved_name else None
            output_status = item.get("status", "failed")
            if output_status in {"queued", "running"}:
                output_status = "failed"
            outputs.append(
                _SetOutput(
                    spec=SetOutputSpec.model_validate(item["spec"]),
                    generation_prompt=str(item.get("generation_prompt", "")),
                    status=output_status,
                    path=output_path if output_path and output_path.is_file() else None,
                    error=item.get("error"),
                    attempts=int(item.get("attempts", 0)),
                    qa_decision=item.get("qa_decision"),
                    product_consistency=_score(item.get("product_consistency")),
                    text_accuracy=_score(item.get("text_accuracy")),
                    style_consistency=_score(item.get("style_consistency")),
                    qa_issues=_as_clean_texts(item.get("qa_issues")),
                    qa_error=item.get("qa_error"),
                    failure_category=item.get("failure_category"),
                    reference_indices=[
                        int(index)
                        for index in item.get("reference_indices", [])
                        if isinstance(index, int)
                    ],
                    camera_record=(
                        item.get("camera_record")
                        if isinstance(item.get("camera_record"), dict)
                        else {}
                    ),
                )
            )
        status = data.get("status", "failed")
        if status in {"queued", "running", "paused"}:
            status = "partial" if any(item.path for item in outputs) else "failed"
        job = _SetJob(
            job_id=job_id,
            mode=data["mode"],
            platform=data.get("platform", "pinduoduo"),
            root=root,
            references=references,
            outputs=outputs,
            created_at=data["created_at"],
            resolution=data.get("resolution", "2K"),
            quality=data.get("quality", "high"),
            reference_purposes=[str(value) for value in data.get("reference_purposes", [])],
            status=status,
            progress=(
                100
                if status in {"succeeded", "partial", "failed"}
                else int(data.get("progress", 0))
            ),
            error=data.get("error"),
            pause_requested=False,
        )
    except (KeyError, TypeError, ValueError, ValidationError, OSError, json.JSONDecodeError):
        return None
    _JOBS[job_id] = job
    if job.status != data.get("status"):
        _persist_job(job)
    return job


def _job_out(job: _SetJob) -> SetJobOut:
    has_images = any(output.path is not None for output in job.outputs)
    return SetJobOut(
        job_id=job.job_id,
        mode=job.mode,
        platform=job.platform,
        status=job.status,  # type: ignore[arg-type]
        progress=job.progress,
        reference_count=len(job.references),
        outputs=[
            SetOutputOut(
                id=output.spec.id,
                title=output.spec.title,
                aspect_ratio=output.spec.aspect_ratio,
                prompt=output.generation_prompt or output.spec.prompt,
                status=output.status,  # type: ignore[arg-type]
                image_url=(
                    f"/api/set-generation/jobs/{job.job_id}/outputs/{output.spec.id}"
                    if output.path is not None
                    else None
                ),
                error=output.error,
                attempts=output.attempts,
                qa_decision=output.qa_decision,  # type: ignore[arg-type]
                product_consistency=output.product_consistency,
                text_accuracy=output.text_accuracy,
                style_consistency=output.style_consistency,
                qa_issues=output.qa_issues,
                qa_error=output.qa_error,
                failure_category=output.failure_category,
                reference_indices=output.reference_indices,
                reference_purposes=[
                    job.reference_purposes[index - 1]
                    for index in output.reference_indices
                    if 0 < index <= len(job.reference_purposes)
                ],
                camera_record=output.camera_record,
            )
            for output in job.outputs
        ],
        created_at=job.created_at,
        archive_url=(f"/api/set-generation/jobs/{job.job_id}/archive" if has_images else None),
        error=job.error,
    )


def _generate_one(
    *,
    api_key: str,
    references: list[tuple[bytes, str]],
    spec: SetOutputSpec,
    resolution: str,
    quality: str,
) -> bytes:
    adapter = UniversalImageGenerationAdapter(
        base_url=_LINGKE_BASE_URL,
        api_key_env="LINKAI_API_KEY",
        api_key=api_key,
        model=_IMAGE_MODEL,
        role="image",
        # Lingke's JSON /images/generations endpoint accepts only public URLs
        # for `images`.  Product references are local uploads, so use its
        # multipart OpenAI-compatible /images/edits endpoint instead.
        adapter="openai",
        provider_alias="lingke-set-edit",
        timeout=420.0,
        max_retry_attempts=2,
        extra={"quality": quality, "response_format": "url"},
    )
    size = _OUTPUT_PIXEL_SIZES[resolution][spec.aspect_ratio]
    response = adapter.generate(
        spec.prompt,
        size=size,
        n=1,
        reference_images=references,
        aspect_ratio=spec.aspect_ratio,
        resolution=resolution,
        quality=quality,
    )
    if not response.images:
        raise RuntimeError("灵客 IMG-2 没有返回图片")
    return bytes(response.images[0])


def _generation_spec(job: _SetJob, spec: SetOutputSpec) -> SetOutputSpec:
    if job.platform != "ozon":
        return spec
    role_rule = (
        "这是 Ozon 首图：使用白色或极浅纯色背景，商品完整、清晰、居中且优先占据画面；"
        "除商品原包装上本就存在的文字外，不新增营销文案、促销标签或 CTA。"
        if spec.id == "oz-main"
        else "画面文案只服务于当前图片角色，保持手机端易读且不遮挡商品。"
    )
    exact_copy = (
        "【必须精确绘制的俄语文案】\n无。不得新增任何营销标题、副标题、角标或 CTA。"
        if spec.id == "oz-main"
        else (
            "【必须精确绘制的俄语文案】\n"
            f"主标题：{spec.headline}\n副标题：{spec.subtitle}\n"
            "必须逐字绘制以上两行俄语，不得翻译、改写、增删、遗漏或添加其他文案。"
        )
    )
    return spec.model_copy(
        update={
            "prompt": (
                f"{spec.prompt}\n\n{_OZON_GENERATION_POLICY}\n{exact_copy}\n{role_rule}"
            )
        }
    )


def _apply_qa(output: _SetOutput, qa: dict[str, object]) -> None:
    decision = _as_clean_text(qa.get("decision")).lower()
    output.qa_decision = decision if decision in {"pass", "review", "regenerate"} else "review"
    output.product_consistency = _score(qa.get("product_consistency"))
    output.text_accuracy = _score(qa.get("text_accuracy"))
    output.style_consistency = _score(qa.get("style_consistency"))
    issues = _as_clean_texts(qa.get("issues"))[:8]
    scene_present = _as_bool(qa.get("scene_present"))
    action_present = _as_bool(qa.get("action_present"))
    plan_match = _score(qa.get("plan_match"))
    page_id = output.spec.id.lower()
    scene_required = any(
        token in page_id for token in ("lifestyle", "scene", "hand", "howto", "how-to")
    )
    action_required = any(
        token in page_id for token in ("lifestyle", "hand", "howto", "how-to")
    )
    if plan_match is not None and plan_match < 60:
        output.qa_decision = "regenerate"
        issues.append(f"镜头计划匹配度仅 {plan_match}，必须按结构化拍摄计划重新生成")
    if scene_required and scene_present is False:
        output.qa_decision = "regenerate"
        issues.append("本页要求真实使用场景，但生成图未出现目标场景")
    if action_required and action_present is False:
        output.qa_decision = "regenerate"
        issues.append("本页要求真实操作动作，但生成图未出现目标动作")
    output.qa_issues = list(dict.fromkeys(issues))[:8]
    output.camera_record = {
        **output.camera_record,
        "actual_view": _as_clean_text(qa.get("actual_view")) or "unknown",
        "actual_shot_size": _as_clean_text(qa.get("actual_shot_size")) or "unknown",
        "scene_present": scene_present,
        "action_present": action_present,
        "plan_match": plan_match,
    }
    output.qa_error = None


def _retry_shot_prompt(spec: SetOutputSpec, issues: list[str], attempt: int) -> str:
    """Compile one clean replacement plan from the original spec and QA result."""
    plan = spec.camera_record
    target_view = _as_clean_text(plan.get("view")) or "按本页镜头计划"
    target_shot = _as_clean_text(plan.get("shot_size")) or "按本页景别计划"
    target_scene = _as_clean_text(plan.get("scene")) or "按本页场景计划"
    correction = "；".join(issues) or "严格恢复本页原定镜头"
    return (
        f"{spec.prompt}\n\n【第 {attempt + 1} 次独立重拍计划】\n"
        f"本次从原始页面计划重新生成，不沿用上一张图的构图。\n"
        f"强制目标视角：{target_view}\n强制目标景别：{target_shot}\n"
        f"强制目标场景/动作：{target_scene}\n必须修正：{correction}\n"
        "禁止退回标准正面三分之四目录构图；无法生成无依据的隐藏面时，改用已绑定参考图中的真实可见面。"
    )


async def _generate_output(
    job: _SetJob,
    output: _SetOutput,
    *,
    api_key: str,
    mimo_api_key: str,
    auto_retry: bool,
) -> bool:
    output.status = "running"
    output.error = None
    output.failure_category = None
    output.qa_error = None
    _persist_job(job)
    max_attempts = 2 if auto_retry else 1
    for attempt_index in range(max_attempts):
        output.attempts += 1
        spec = _generation_spec(job, output.spec)
        if attempt_index and output.qa_issues:
            spec = spec.model_copy(
                update={"prompt": _retry_shot_prompt(spec, output.qa_issues, attempt_index)}
            )
        output.generation_prompt = spec.prompt
        page_references, output.reference_indices = _references_for_output(job, output)
        output.camera_record = output.spec.camera_record or {
            "page_id": output.spec.id,
            "reference_indices": output.reference_indices,
        }
        _persist_job(job)
        try:
            generated = await asyncio.to_thread(
                _generate_one,
                api_key=api_key,
                references=page_references,
                spec=spec,
                resolution=job.resolution,
                quality=job.quality,
            )
            output_path = job.root / "outputs" / f"{output.spec.id}.png"
            await asyncio.to_thread(_save_png, generated, output_path)
            output.path = output_path
            output.status = "succeeded"
            if mimo_api_key:
                try:
                    qa = await asyncio.to_thread(
                        _qa_with_mimo,
                        api_key=mimo_api_key,
                        references=page_references,
                        generated=output_path.read_bytes(),
                        spec=output.spec,
                        platform=job.platform,
                        previous_generated=[
                            item.path.read_bytes()
                            for item in job.outputs
                            if item is not output and item.path is not None
                        ][-3:],
                    )
                    _apply_qa(output, qa)
                except Exception as exc:  # noqa: BLE001
                    output.qa_decision = "review"
                    output.qa_error = str(exc)
                    output.failure_category = _failure_category(exc)
            _persist_job(job)
            if output.qa_decision != "regenerate" or attempt_index + 1 >= max_attempts:
                return True
        except Exception as exc:  # noqa: BLE001
            output.status = "failed"
            output.error = str(exc)
            output.failure_category = _failure_category(exc)
            _persist_job(job)
            return False
    return output.path is not None


def _recalculate_job(job: _SetJob) -> None:
    succeeded = sum(output.status == "succeeded" for output in job.outputs)
    failed = sum(output.status == "failed" for output in job.outputs)
    needs_attention = any(
        output.qa_decision in {"review", "regenerate"} for output in job.outputs
    )
    if succeeded == len(job.outputs) and not needs_attention:
        job.status = "succeeded"
    elif succeeded:
        job.status = "partial"
    elif failed == len(job.outputs):
        job.status = "failed"
    else:
        job.status = "running"
    job.progress = 100 if job.status in {"succeeded", "partial", "failed"} else job.progress
    job.error = (
        "整套图片生成失败，请检查灵客 API Key、模型权限或账户余额"
        if job.status == "failed"
        else None
    )


async def _run_job(job: _SetJob, *, api_key: str, mimo_api_key: str) -> None:
    async with _RUNNING_LIMIT:
        job.status = "running"
        job.progress = 8
        _persist_job(job)
        total = len(job.outputs)
        try:
            for index, output in enumerate(job.outputs):
                while job.pause_requested:
                    job.status = "paused"
                    _persist_job(job)
                    await asyncio.sleep(0.25)
                job.status = "running"
                job.progress = 8 + int(86 * index / total)
                _persist_job(job)
                await _generate_output(
                    job,
                    output,
                    api_key=api_key,
                    mimo_api_key=mimo_api_key,
                    auto_retry=True,
                )
            _recalculate_job(job)
            _persist_job(job)
        finally:
            api_key = ""
            mimo_api_key = ""


async def _run_retry(
    job: _SetJob, output: _SetOutput, *, api_key: str, mimo_api_key: str
) -> None:
    async with _RUNNING_LIMIT:
        job.status = "running"
        job.progress = 95
        _persist_job(job)
        try:
            await _generate_output(
                job,
                output,
                api_key=api_key,
                mimo_api_key=mimo_api_key,
                auto_retry=False,
            )
            _recalculate_job(job)
            _persist_job(job)
        finally:
            api_key = ""
            mimo_api_key = ""


async def _run_failed_retries(
    job: _SetJob,
    outputs: list[_SetOutput],
    *,
    api_key: str,
    mimo_api_key: str,
) -> None:
    async with _RUNNING_LIMIT:
        job.status = "running"
        try:
            for output in outputs:
                while job.pause_requested:
                    job.status = "paused"
                    _persist_job(job)
                    await asyncio.sleep(0.25)
                job.status = "running"
                await _generate_output(
                    job,
                    output,
                    api_key=api_key,
                    mimo_api_key=mimo_api_key,
                    auto_retry=False,
                )
            _recalculate_job(job)
            _persist_job(job)
        finally:
            api_key = ""
            mimo_api_key = ""


async def _read_references(images: list[UploadFile]) -> list[tuple[bytes, str]]:
    if not 1 <= len(images) <= _MAX_REFERENCES:
        raise HTTPException(status_code=422, detail="请上传 1 至 12 张产品参考图")
    references: list[tuple[bytes, str]] = []
    total_bytes = 0
    for upload in images:
        mime = _mime_for_upload(upload)
        data = await upload.read(_MAX_IMAGE_BYTES + 1)
        if not data or len(data) > _MAX_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail="单张产品图片不能超过 10MB")
        total_bytes += len(data)
        if total_bytes > _MAX_TOTAL_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail="全部产品图片合计不能超过 60MB")
        references.append((data, mime))
    return references


def _clean_key(value: str, label: str) -> str:
    clean = value.strip()
    if len(clean) < 8 or len(clean) > 512:
        raise HTTPException(status_code=422, detail=f"请输入有效的 {label} API Key")
    return clean


@router.post("/analyze", response_model=SetAnalysisOut)
async def analyze_set_images(
    images: Annotated[list[UploadFile], File(description="多角度产品参考图")],
    mimo_api_key: Annotated[str, Form(description="MiMo Token Plan API Key")],
    description: Annotated[str, Form(max_length=4_000)] = "",
    copy_plan_json: Annotated[str, Form(max_length=30_000)] = "[]",
    style_options_json: Annotated[str, Form(max_length=30_000)] = "[]",
    platform: Annotated[Literal["pinduoduo", "ozon"], Form()] = "pinduoduo",
    ozon_product_recognition_deep_thinking: Annotated[bool, Form()] = False,
    ozon_russian_copy_deep_thinking: Annotated[bool, Form()] = False,
) -> SetAnalysisOut:
    clean_key = _clean_key(mimo_api_key, "MiMo")
    try:
        raw_plan = json.loads(copy_plan_json)
        if not isinstance(raw_plan, list):
            raise TypeError
        copy_plan = [CopyPlanItem.model_validate(item) for item in raw_plan]
    except (json.JSONDecodeError, TypeError, ValidationError) as exc:
        raise HTTPException(status_code=422, detail="文案页面计划格式不正确") from exc
    if not 1 <= len(copy_plan) <= 12:
        raise HTTPException(status_code=422, detail="请至少选择 1 个页面生成 MiMo 文案")
    if len({item.id for item in copy_plan}) != len(copy_plan):
        raise HTTPException(status_code=422, detail="文案页面 ID 不能重复")
    try:
        raw_style_options = json.loads(style_options_json)
        if not isinstance(raw_style_options, list):
            raise TypeError
        style_options = [StyleOption.model_validate(item) for item in raw_style_options]
    except (json.JSONDecodeError, TypeError, ValidationError) as exc:
        raise HTTPException(status_code=422, detail="视觉风格预设格式不正确") from exc
    if len(style_options) > 16:
        raise HTTPException(status_code=422, detail="最多提供 16 个视觉风格预设")
    if len({style.id for style in style_options}) != len(style_options):
        raise HTTPException(status_code=422, detail="视觉风格预设 ID 不能重复")
    references = await _read_references(images)
    try:
        results: list[dict[str, object]] = []
        for start in range(0, len(references), 3):
            batch = references[start : start + 3]
            batch_results: list[dict[str, object] | None] = [None] * len(batch)
            missing: list[tuple[int, bytes]] = []
            for offset, (data, _mime) in enumerate(batch):
                cached = _cached_image_analysis(data)
                if cached is None:
                    missing.append((offset, data))
                else:
                    batch_results[offset] = cached
            if missing:
                fresh_results = await asyncio.gather(
                    *[
                        asyncio.to_thread(
                            _analyze_one_with_mimo,
                            api_key=clean_key,
                            image=data,
                            description=description,
                            index=start + offset,
                            thinking_enabled=(
                                platform == "ozon"
                                and ozon_product_recognition_deep_thinking
                            ),
                        )
                        for offset, data in missing
                    ]
                )
                for (offset, data), result in zip(missing, fresh_results, strict=True):
                    _cache_image_analysis(data, result)
                    batch_results[offset] = result
            results.extend(result for result in batch_results if result is not None)
    except Exception as exc:  # noqa: BLE001
        # The client already prefixes this endpoint's error with “MiMo 产品识别失败”.
        # Keep the server detail focused on the cause so users do not see it twice.
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    def first_text(key: str) -> str:
        candidates = (_as_clean_text(item.get(key)) for item in results)
        return next((value for value in candidates if value), "")

    selling_points: list[str] = []
    evidence: list[str] = []
    for item in results:
        for point in _as_clean_texts(item.get("selling_points")):
            if _UNCONFIRMED_SELLING_POINT_RE.search(point):
                continue
            if point not in selling_points:
                selling_points.append(point)
        for proof in _as_clean_texts(item.get("evidence")):
            if proof not in evidence:
                evidence.append(proof)

    product_name = first_text("product_name")
    brand = first_text("brand")
    category = first_text("category")
    reference_views: list[dict[str, object]] = []
    allowed_views = {"front", "back", "side", "top", "bottom", "detail", "package", "scene"}
    for index, item in enumerate(results, start=1):
        view = _as_clean_text(item.get("visible_view")).lower()
        if view not in allowed_views:
            view = "unknown"
        reference_views.append(
            {
                "index": index,
                "view": view,
                "confidence": _score(item.get("view_confidence")) or 0,
                "visible_features": _as_clean_texts(item.get("visible_features"))[:8],
            }
        )
    recommended_style_id = ""
    recommended_style_reason = ""
    recommendation_task: asyncio.Task[tuple[str, str]] | None = None
    if platform == "ozon" and style_options:
        recommendation_task = asyncio.create_task(
            asyncio.to_thread(
                _recommend_ozon_visual_style,
                api_key=clean_key,
                product_name=product_name,
                brand=brand,
                category=category,
                selling_points=selling_points[:8],
                evidence=evidence[:12],
                styles=style_options,
            )
        )
    try:
        if platform == "ozon":
            ozon_copy_plan = [item for item in copy_plan if item.id != "oz-main"]
            copy_suggestions = (
                await asyncio.to_thread(
                    _generate_ozon_copy_suggestions,
                    api_key=clean_key,
                    product_name=product_name,
                    brand=brand,
                    category=category,
                    selling_points=selling_points[:8],
                    evidence=evidence[:12],
                    plan=ozon_copy_plan,
                    thinking_enabled=ozon_russian_copy_deep_thinking,
                )
                if ozon_copy_plan
                else {}
            )
        else:
            copy_suggestions = await asyncio.to_thread(
                _generate_copy_suggestions,
                api_key=clean_key,
                product_name=product_name,
                brand=brand,
                category=category,
                selling_points=selling_points[:8],
                evidence=evidence[:12],
                plan=copy_plan,
            )
    except Exception as exc:  # noqa: BLE001
        if recommendation_task is not None:
            recommendation_task.cancel()
        raise HTTPException(status_code=503, detail=f"MiMo 页面文案生成失败：{exc}") from exc
    if recommendation_task is not None:
        try:
            recommended_style_id, recommended_style_reason = await recommendation_task
        except Exception:  # noqa: BLE001
            # A recommendation must never block product copy generation. The
            # operator can still choose any preset manually.
            recommended_style_id = ""
            recommended_style_reason = ""
    clean_key = ""

    return SetAnalysisOut(
        product_name=product_name,
        brand=brand,
        category=category,
        brand_color=first_text("brand_color"),
        selling_points=selling_points[:8],
        evidence=evidence[:12],
        reference_views=reference_views,
        copy_suggestions=copy_suggestions,
        recommended_style_id=recommended_style_id,
        recommended_style_reason=recommended_style_reason,
        analyzed_images=len(results),
    )


@router.post("/jobs", response_model=SetJobOut, status_code=202)
async def create_set_job(
    images: Annotated[list[UploadFile], File(description="多角度产品参考图")],
    api_key: Annotated[str, Form(description="灵客 API Key")],
    mimo_api_key: Annotated[str, Form(description="MiMo Token Plan API Key")],
    mode: Annotated[Literal["main", "detail"], Form()],
    outputs_json: Annotated[str, Form(max_length=100_000)],
    platform: Annotated[Literal["pinduoduo", "ozon"], Form()] = "pinduoduo",
    resolution: Annotated[str, Form()] = "2K",
    quality: Annotated[str, Form()] = "high",
    reference_meta_json: Annotated[str, Form(max_length=20_000)] = "[]",
) -> SetJobOut:
    clean_key = _clean_key(api_key, "灵客")
    clean_mimo_key = _clean_key(mimo_api_key, "MiMo")
    clean_resolution = resolution.strip().upper()
    if clean_resolution not in {"1K", "2K", "4K"}:
        raise HTTPException(status_code=422, detail="分辨率必须是 1K、2K 或 4K")
    clean_quality = quality.strip().lower()
    if clean_quality not in {"low", "medium", "high"}:
        raise HTTPException(status_code=422, detail="质量必须是 low、medium 或 high")
    try:
        raw_outputs = json.loads(outputs_json)
        if not isinstance(raw_outputs, list):
            raise TypeError
        specs = [SetOutputSpec.model_validate(item) for item in raw_outputs]
    except (json.JSONDecodeError, TypeError, ValidationError) as exc:
        raise HTTPException(status_code=422, detail="套图输出方案格式不正确") from exc
    if not 1 <= len(specs) <= 12:
        raise HTTPException(status_code=422, detail="每套图片必须包含 1 至 12 个输出")
    if len({spec.id for spec in specs}) != len(specs):
        raise HTTPException(status_code=422, detail="套图输出 ID 不能重复")
    if platform == "ozon" and mode == "main" and specs[0].id != "oz-main":
        raise HTTPException(
            status_code=422,
            detail="Ozon 主图套图必须保留 OZ-01 标准首图并排在第一张",
        )
    if platform == "ozon":
        for spec in specs:
            if problem := _ozon_output_copy_problem(spec):
                raise HTTPException(
                    status_code=422,
                    detail=(
                        f"{spec.title} 的俄语文案不合格：{problem}。"
                        "请在俄语确认框修正后再生成。"
                    ),
                )
    references = await _read_references(images)
    try:
        raw_reference_meta = json.loads(reference_meta_json)
        if not isinstance(raw_reference_meta, list):
            raise TypeError
        metadata = [ReferenceMeta.model_validate(item) for item in raw_reference_meta]
    except (json.JSONDecodeError, TypeError, ValidationError) as exc:
        raise HTTPException(status_code=422, detail="参考图用途格式不正确") from exc
    # Metadata is order-aligned with multipart uploads. Missing metadata stays
    # safe as ``other`` so legacy clients continue to work.
    reference_purposes = [
        metadata[index].purpose if index < len(metadata) else "other"
        for index in range(len(references))
    ]
    job_id = f"set_{uuid.uuid4().hex}"
    root = imagegen_output_dir() / "sets" / job_id
    sources_dir = root / "sources"
    sources_dir.mkdir(parents=True, exist_ok=True)
    for index, (data, mime) in enumerate(references, start=1):
        (sources_dir / f"reference-{index:02d}{_extension_for_mime(mime)}").write_bytes(data)

    job = _SetJob(
        job_id=job_id,
        mode=mode,
        platform=platform,
        root=root,
        references=references,
        outputs=[_SetOutput(spec=spec) for spec in specs],
        created_at=datetime.now(UTC).isoformat(),
        resolution=clean_resolution,
        quality=clean_quality,
        reference_purposes=reference_purposes,
    )
    _JOBS[job_id] = job
    _persist_job(job)
    task = asyncio.create_task(
        _run_job(job, api_key=clean_key, mimo_api_key=clean_mimo_key)
    )
    _TASKS[job_id] = task
    task.add_done_callback(lambda _task: _TASKS.pop(job_id, None))
    return _job_out(job)


@router.get("/jobs", response_model=list[SetJobOut])
def list_set_jobs() -> list[SetJobOut]:
    jobs_root = imagegen_output_dir() / "sets"
    if not jobs_root.is_dir():
        return []
    jobs = []
    for path in jobs_root.glob("set_*"):
        job = _load_job(path.name)
        if job is not None:
            jobs.append(job)
    jobs.sort(key=lambda item: item.created_at, reverse=True)
    return [_job_out(job) for job in jobs[:100]]


@router.get("/jobs/{job_id}", response_model=SetJobOut)
def get_set_job(job_id: str) -> SetJobOut:
    job = _load_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="套图任务不存在")
    return _job_out(job)


@router.post("/jobs/{job_id}/pause", response_model=SetJobOut)
def pause_set_job(job_id: str) -> SetJobOut:
    job = _load_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="套图任务不存在")
    if job.status not in {"queued", "running", "paused"}:
        raise HTTPException(status_code=409, detail="当前任务不能暂停")
    job.pause_requested = True
    job.status = "paused"
    _persist_job(job)
    return _job_out(job)


@router.post("/jobs/{job_id}/resume", response_model=SetJobOut)
def resume_set_job(job_id: str) -> SetJobOut:
    job = _load_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="套图任务不存在")
    if not job.pause_requested or not any(
        key == job_id or key.startswith(f"{job_id}:") for key in _TASKS
    ):
        raise HTTPException(status_code=409, detail="该任务没有可继续的后台生成")
    job.pause_requested = False
    job.status = "running"
    _persist_job(job)
    return _job_out(job)


@router.post("/jobs/{job_id}/retry-failed", response_model=SetJobOut, status_code=202)
async def retry_failed_set_outputs(
    job_id: str,
    api_key: Annotated[str, Form(description="灵客 API Key")],
    mimo_api_key: Annotated[str, Form(description="MiMo Token Plan API Key")],
) -> SetJobOut:
    job = _load_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="套图任务不存在")
    if any(key == job_id or key.startswith(f"{job_id}:") for key in _TASKS):
        raise HTTPException(status_code=409, detail="该套图任务仍在生成中")
    failed = [output for output in job.outputs if output.status == "failed"]
    if not failed:
        raise HTTPException(status_code=409, detail="没有需要重试的失败项")
    if job.platform == "ozon":
        for output in failed:
            if problem := _ozon_output_copy_problem(output.spec):
                raise HTTPException(
                    status_code=422,
                    detail=(
                        f"{output.spec.title} 的俄语文案不合格：{problem}。"
                        "请重新生成并确认俄语文案后再重试。"
                    ),
                )
    clean_key = _clean_key(api_key, "灵客")
    clean_mimo_key = _clean_key(mimo_api_key, "MiMo")
    for output in failed:
        output.status = "queued"
        output.error = None
    job.pause_requested = False
    job.status = "running"
    _persist_job(job)
    task = asyncio.create_task(
        _run_failed_retries(
            job, failed, api_key=clean_key, mimo_api_key=clean_mimo_key
        )
    )
    _TASKS[job_id] = task
    task.add_done_callback(lambda _task: _TASKS.pop(job_id, None))
    return _job_out(job)


@router.post("/jobs/{job_id}/outputs/{output_id}/retry", response_model=SetJobOut, status_code=202)
async def retry_set_output(
    job_id: str,
    output_id: str,
    api_key: Annotated[str, Form(description="灵客 API Key")],
    mimo_api_key: Annotated[str, Form(description="MiMo Token Plan API Key")],
) -> SetJobOut:
    job = _load_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="套图任务不存在")
    task_key = f"{job_id}:{output_id}"
    if any(key == job_id or key.startswith(f"{job_id}:") for key in _TASKS):
        raise HTTPException(status_code=409, detail="该套图任务仍在生成中")
    output = next((item for item in job.outputs if item.spec.id == output_id), None)
    if output is None:
        raise HTTPException(status_code=404, detail="套图输出不存在")
    if output.status == "succeeded":
        raise HTTPException(status_code=409, detail="成功项不会重复生成")
    if job.platform == "ozon":
        if problem := _ozon_output_copy_problem(output.spec):
            raise HTTPException(
                status_code=422,
                detail=(
                    f"{output.spec.title} 的俄语文案不合格：{problem}。"
                    "请重新生成并确认俄语文案后再重试。"
                ),
            )
    clean_key = _clean_key(api_key, "灵客")
    clean_mimo_key = _clean_key(mimo_api_key, "MiMo")
    output.status = "queued"
    output.error = None
    job.status = "running"
    job.progress = 95
    _persist_job(job)
    task = asyncio.create_task(
        _run_retry(job, output, api_key=clean_key, mimo_api_key=clean_mimo_key)
    )
    _TASKS[task_key] = task
    task.add_done_callback(lambda _task: _TASKS.pop(task_key, None))
    return _job_out(job)


@router.get("/jobs/{job_id}/outputs/{output_id}")
def get_set_output(job_id: str, output_id: str) -> FileResponse:
    job = _load_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="套图任务不存在")
    output = next((item for item in job.outputs if item.spec.id == output_id), None)
    if output is None or output.path is None or not output.path.is_file():
        raise HTTPException(status_code=404, detail="套图输出尚未生成")
    return FileResponse(output.path, media_type="image/png", filename=f"{output_id}.png")


@router.get("/jobs/{job_id}/archive")
def download_set_archive(job_id: str) -> FileResponse:
    job = _load_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="套图任务不存在")
    available = [output for output in job.outputs if output.path and output.path.is_file()]
    if not available:
        raise HTTPException(status_code=404, detail="当前没有可下载的套图")
    archive_path = job.root / f"{job.mode}-set.zip"
    with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for index, output in enumerate(available, start=1):
            archive.write(
                output.path,
                arcname=(
                    f"{index:02d}-{output.spec.id}-"
                    f"{_safe_filename(output.spec.title)}.png"
                ),
            )
        archive.writestr(
            "quality-report.json",
            json.dumps(_job_payload(job), ensure_ascii=False, indent=2),
        )
        failed = [
            {"id": output.spec.id, "title": output.spec.title, "error": output.error}
            for output in job.outputs
            if output.status == "failed"
        ]
        archive.writestr(
            "failed-items.json",
            json.dumps(failed, ensure_ascii=False, indent=2),
        )
    return FileResponse(
        archive_path,
        media_type="application/zip",
        filename=f"{job.mode}-set-{job.job_id[-8:]}.zip",
    )
