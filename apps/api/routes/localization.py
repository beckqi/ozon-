"""Translation endpoint for the multilingual image-localisation workspace."""

from __future__ import annotations

import asyncio
import json
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from services.providers._http import make_session
from services.providers.base import ChatLLM, Message

router = APIRouter(prefix="/api/localization", tags=["localization"])

_MIMO_BASE_URL = "https://token-plan-cn.xiaomimimo.com/v1"
_MIMO_MODEL = "mimo-v2.5"


class TranslateCopyRequest(BaseModel):
    texts: list[str] = Field(min_length=1, max_length=60)
    target_language: Literal["en", "ru"]
    mimo_api_key: str = Field(default="", max_length=512, repr=False)


class TranslateCopyResponse(BaseModel):
    translations: list[str]


def _parse_translation_list(raw: object, expected_count: int) -> list[str]:
    if isinstance(raw, list):
        raw = "".join(
            str(item.get("text", ""))
            for item in raw
            if isinstance(item, dict) and item.get("type") == "text"
        )
    text = str(raw or "").strip()
    if text.startswith("```"):
        text = text.split("\n", 1)[-1].rsplit("```", 1)[0].strip()
    parsed = json.loads(text)
    if not isinstance(parsed, list) or len(parsed) != expected_count:
        raise ValueError("translation array has an invalid length")
    if not all(isinstance(item, str) and item.strip() for item in parsed):
        raise ValueError("translation array contains an invalid item")
    return [item.strip() for item in parsed]


def _translate_with_mimo(*, api_key: str, texts: list[str], language: str) -> list[str]:
    prompt = (
        f"Translate every item below into concise, natural {language} e-commerce image copy. "
        "Preserve all brand names, model names, numbers, units and punctuation exactly. "
        "Do not add claims or explanations. Return ONLY a JSON array of strings with exactly "
        f"{len(texts)} entries in the same order.\n\n{json.dumps(texts, ensure_ascii=False)}"
    )
    payload = {
        "model": _MIMO_MODEL,
        "messages": [
            {"role": "system", "content": "You are a precise product-copy translator."},
            {"role": "user", "content": prompt},
        ],
        "thinking": {"type": "disabled"},
        "max_completion_tokens": 2_000,
    }
    with make_session(timeout=90.0, max_retries=1) as session:
        response = session.post(
            f"{_MIMO_BASE_URL}/chat/completions",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json=payload,
        )
    if response.status_code >= 400:
        raise RuntimeError(f"小米 MiMo 翻译请求失败（HTTP {response.status_code}）")
    try:
        message = response.json()["choices"][0]["message"]
        raw = message.get("content") or message.get("output_text") or message.get("text")
        return _parse_translation_list(raw, len(texts))
    except (KeyError, IndexError, TypeError, ValueError, json.JSONDecodeError) as exc:
        raise RuntimeError("小米 MiMo 未返回完整的翻译结果") from exc


@router.post("/translate", response_model=TranslateCopyResponse)
async def translate_copy(
    payload: TranslateCopyRequest, request: Request
) -> TranslateCopyResponse:
    """Translate confirmed OCR strings without inventing product facts."""
    clean_texts = [text.strip() for text in payload.texts]
    if any(not text for text in clean_texts):
        raise HTTPException(status_code=422, detail="texts cannot contain empty strings")

    language = "Russian" if payload.target_language == "ru" else "English"
    mimo_api_key = payload.mimo_api_key.strip()
    if mimo_api_key:
        try:
            translations = await asyncio.to_thread(
                _translate_with_mimo,
                api_key=mimo_api_key,
                texts=clean_texts,
                language=language,
            )
        except RuntimeError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        return TranslateCopyResponse(translations=translations)

    try:
        adapter = request.app.state.registry.get("llm")
    except Exception as exc:  # provider configuration errors surface as an unavailable service
        raise HTTPException(
            status_code=503,
            detail="未配置小米 MiMo API Key；请在设置页填写并保存后重试。",
        ) from exc
    if not isinstance(adapter, ChatLLM):
        raise HTTPException(
            status_code=503,
            detail="未配置小米 MiMo API Key；请在设置页填写并保存后重试。",
        )
    prompt = (
        f"Translate every item below into concise, natural {language} e-commerce image copy. "
        "Preserve all brand names, model names, numbers, units and punctuation exactly. "
        "Do not add claims or explanations. Return ONLY a JSON array of strings with exactly "
        f"{len(clean_texts)} entries in the same order.\n\n"
        + json.dumps(clean_texts, ensure_ascii=False)
    )
    try:
        response = await asyncio.to_thread(
            adapter.complete,
            [Message(role="system", content="You are a precise product-copy translator."), Message(role="user", content=prompt)],
            max_tokens=1200,
        )
        parsed = _parse_translation_list(response.text, len(clean_texts))
    except Exception as exc:
        raise HTTPException(status_code=502, detail="翻译服务返回结果无效，请检查 MiMo 配置后重试。") from exc
    return TranslateCopyResponse(translations=parsed)
