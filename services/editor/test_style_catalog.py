from __future__ import annotations

import io

from PIL import Image

from services.editor.style_catalog import STYLE_BY_ID, STYLE_PRESETS, recommend_styles


def _image_bytes(color: tuple[int, int, int]) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (128, 128), color).save(buffer, format="PNG")
    return buffer.getvalue()


def test_catalog_has_twenty_distinct_universal_styles() -> None:
    assert len(STYLE_PRESETS) >= 20
    assert len(STYLE_BY_ID) == len(STYLE_PRESETS)
    assert {"clean-studio", "promotion", "food-appetite", "tech-futuristic"} <= set(
        STYLE_BY_ID
    )


def test_food_copy_recommends_food_visual_language() -> None:
    category, recommendations = recommend_styles(
        _image_bytes((230, 220, 200)), ["每日坚果", "净含量 500g"]
    )

    assert category == "食品饮料"
    assert recommendations[0].style_id == "food-appetite"
    assert len(recommendations) == 3


def test_unknown_product_falls_back_to_safe_generic_styles() -> None:
    category, recommendations = recommend_styles(_image_bytes((210, 210, 210)), [])

    assert category == "通用商品"
    assert recommendations[0].style_id == "clean-studio"
    assert all(item.style_id in STYLE_BY_ID for item in recommendations)
