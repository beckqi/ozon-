"""Universal e-commerce visual style catalogue and local recommendations."""

from __future__ import annotations

import io
from dataclasses import dataclass

from PIL import Image, ImageStat, UnidentifiedImageError

AUTO_STYLE_ID = "smart-auto"


@dataclass(frozen=True, slots=True)
class StylePreset:
    style_id: str
    label: str
    group: str
    prompt: str


@dataclass(frozen=True, slots=True)
class StyleRecommendation:
    style_id: str
    label: str
    reason: str


STYLE_PRESETS: tuple[StylePreset, ...] = (
    StylePreset(
        "white-background",
        "纯白标准主图",
        "基础商业",
        "纯白无缝背景的标准电商主图，柔和棚拍光和自然接触阴影，主体完整居中并占据主要画面，不增加道具",
    ),
    StylePreset(
        "clean-studio",
        "明亮商业棚拍",
        "基础商业",
        "明亮干净的商业摄影棚，浅灰或米白渐变背景，柔和但有层次的布光，主体突出且边缘清晰",
    ),
    StylePreset(
        "premium-minimal",
        "高级极简",
        "基础商业",
        "克制的高级极简广告风格，少量几何台面和大面积留白，中性色调，精致光影，不堆砌装饰",
    ),
    StylePreset(
        "premium-color",
        "品牌色块",
        "基础商业",
        "与商品主色协调的高级色块背景，现代电商海报构图，色彩有品牌感但不过度饱和",
    ),
    StylePreset(
        "dark-luxury",
        "暗调奢华",
        "基础商业",
        "深色低调奢华商业摄影，轮廓光勾勒商品，克制反射与高级材质台面，保持标签和暗部细节可辨",
    ),
    StylePreset(
        "lifestyle",
        "自然生活场景",
        "场景陈列",
        "真实自然的轻生活场景陈列，环境明确但简洁，道具只用于解释商品用途，不喧宾夺主",
    ),
    StylePreset(
        "natural-fresh",
        "清新自然",
        "场景陈列",
        "清新自然的明亮场景，柔和日光、浅色背景和少量植物或自然材质点缀，画面通透可信",
    ),
    StylePreset(
        "flat-lay",
        "平铺俯拍",
        "场景陈列",
        "整洁的平铺俯拍商业构图，元素排列有秩序并保留呼吸感；仅使用与商品强相关的少量道具",
    ),
    StylePreset(
        "material-macro",
        "材质微距",
        "细节展示",
        "商业级材质特写，突出真实纹理、工艺、表面和边缘细节，同时保留足够完整的商品识别信息",
    ),
    StylePreset(
        "bundle-display",
        "套装组合陈列",
        "细节展示",
        "按照输入图中的真实数量进行套装组合陈列，层次清楚、标签朝向合理，绝不增加或减少单品和配件",
    ),
    StylePreset(
        "multi-angle",
        "多角度展示",
        "细节展示",
        "在参考图信息充分时制作整洁的多角度网格展示；看不到的背面、内部和结构不得猜测或虚构",
    ),
    StylePreset(
        "promotion",
        "平台爆款促销",
        "营销广告",
        "高点击电商促销构图，使用克制的红橙强调色、明确视觉中心和移动端缩略图冲击力，避免廉价贴纸堆叠",
    ),
    StylePreset(
        "seasonal",
        "节日营销",
        "营销广告",
        "带有节日氛围但不过度拥挤的商业主图，仅加入少量通用节庆色彩和装饰，不虚构折扣、价格和活动承诺",
    ),
    StylePreset(
        "creative-floating",
        "创意悬浮广告",
        "营销广告",
        "具有空间层次的创意悬浮广告构图，背景干净、光影统一；商品自身结构、数量和包装保持完全真实",
    ),
    StylePreset(
        "tech-futuristic",
        "科技未来感",
        "品类专用",
        "现代科技产品广告语言，冷灰或深色渐变背景，精确轮廓光、金属与玻璃质感，避免虚构界面和功能",
    ),
    StylePreset(
        "food-appetite",
        "食品食欲氛围",
        "品类专用",
        "自然诱人的食品商业摄影，真实色泽、柔和暖光和干净餐桌氛围；包装商品保持原样，不虚构配料和分量",
    ),
    StylePreset(
        "beauty-luxury",
        "美妆轻奢",
        "品类专用",
        "轻奢美妆商业摄影，细腻柔光、干净镜面或石材台面、克制高光，准确保留瓶身、标签和容量信息",
    ),
    StylePreset(
        "playful",
        "母婴童趣",
        "品类专用",
        "安全友好的母婴童趣视觉，柔和明亮配色、圆润道具和清晰主体，不加入可能误导年龄或功能的元素",
    ),
    StylePreset(
        "model-showcase",
        "服饰模特展示",
        "品类专用",
        "自然可信的服饰或可穿戴商品展示，突出剪裁、比例和材质；商品款式、图案、颜色和配件必须与参考图一致",
    ),
    StylePreset(
        "ugc-authentic",
        "UGC 真实买家秀",
        "品类专用",
        "真实手机随拍感的使用场景，轻微自然瑕疵、不过度修饰的光线和可信生活环境，但主体仍需清晰可辨",
    ),
    StylePreset(
        "before-after",
        "使用前后对比",
        "品类专用",
        "简洁的左右对比信息构图，仅表现参考资料能够支持的真实差异，不夸大效果，不虚构功效或测试数据",
    ),
)

STYLE_BY_ID = {preset.style_id: preset for preset in STYLE_PRESETS}

_CATEGORY_RULES: tuple[tuple[str, tuple[str, ...], tuple[str, ...]], ...] = (
    (
        "食品饮料",
        ("食品", "零食", "饼干", "饮料", "咖啡", "茶", "果汁", "牛奶", "坚果", "糕点", "酱"),
        ("food-appetite", "clean-studio", "flat-lay"),
    ),
    (
        "美妆个护",
        ("护肤", "精华", "面膜", "乳液", "洗发", "香水", "口红", "粉底", "美容", "洁面"),
        ("beauty-luxury", "premium-minimal", "clean-studio"),
    ),
    (
        "数码家电",
        ("耳机", "充电", "手机", "智能", "电器", "蓝牙", "电池", "音箱", "键盘", "鼠标", "led"),
        ("tech-futuristic", "clean-studio", "dark-luxury"),
    ),
    (
        "服饰鞋包",
        ("连衣裙", "上衣", "裤", "鞋", "袜", "外套", "衬衫", "背包", "女装", "男装", "服饰"),
        ("model-showcase", "lifestyle", "material-macro"),
    ),
    (
        "家居日用",
        ("毛巾", "家居", "收纳", "清洁", "厨具", "床品", "拖把", "水杯", "餐具", "浴巾"),
        ("lifestyle", "natural-fresh", "material-macro"),
    ),
    (
        "母婴玩具",
        ("婴儿", "宝宝", "儿童", "玩具", "积木", "奶瓶", "母婴", "童装"),
        ("playful", "clean-studio", "lifestyle"),
    ),
    (
        "珠宝配饰",
        ("珠宝", "项链", "戒指", "耳环", "手表", "饰品", "手链", "吊坠"),
        ("dark-luxury", "premium-minimal", "material-macro"),
    ),
    (
        "工具五金",
        ("工具", "五金", "电钻", "扳手", "螺丝", "刀具", "配件", "机械"),
        ("clean-studio", "tech-futuristic", "material-macro"),
    ),
)


def _image_characteristics(image_bytes: bytes) -> tuple[float, float]:
    """Return approximate luminance and saturation in the 0-255 range."""

    try:
        with Image.open(io.BytesIO(image_bytes)) as image:
            image.load()
            rgb = image.convert("RGB")
            rgb.thumbnail((96, 96))
            mean = ImageStat.Stat(rgb).mean
            luminance = 0.2126 * mean[0] + 0.7152 * mean[1] + 0.0722 * mean[2]
            saturation = ImageStat.Stat(rgb.convert("HSV")).mean[1]
            return luminance, saturation
    except (UnidentifiedImageError, OSError):
        return 160.0, 45.0


def recommend_styles(
    image_bytes: bytes,
    texts: list[str] | tuple[str, ...],
    *,
    extra_text: str = "",
) -> tuple[str, tuple[StyleRecommendation, ...]]:
    """Recommend safe styles without making an additional paid model call."""

    searchable = " ".join((*texts, extra_text)).lower()
    category = "通用商品"
    style_ids: tuple[str, ...] = ("clean-studio", "premium-minimal", "lifestyle")
    for label, keywords, candidates in _CATEGORY_RULES:
        if any(keyword in searchable for keyword in keywords):
            category = label
            style_ids = candidates
            break

    luminance, saturation = _image_characteristics(image_bytes)
    if category == "通用商品":
        if luminance < 85:
            style_ids = ("clean-studio", "premium-minimal", "dark-luxury")
        elif saturation > 105:
            style_ids = ("clean-studio", "premium-minimal", "flat-lay")

    recommendations: list[StyleRecommendation] = []
    for index, style_id in enumerate(style_ids):
        preset = STYLE_BY_ID[style_id]
        if category == "通用商品":
            reason = (
                "商品信息不足时优先选择稳定、低风险的通用商业构图"
                if index == 0
                else "根据原图明暗和色彩提供的安全备选方向"
            )
        else:
            reason = f"根据图片文字与补充要求判断为{category}，此风格与该品类的常见购买场景匹配"
        recommendations.append(
            StyleRecommendation(style_id=style_id, label=preset.label, reason=reason)
        )
    return category, tuple(recommendations)


__all__ = [
    "AUTO_STYLE_ID",
    "STYLE_BY_ID",
    "STYLE_PRESETS",
    "StylePreset",
    "StyleRecommendation",
    "recommend_styles",
]
