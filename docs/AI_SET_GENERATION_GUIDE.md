# 套图生成项目：给其他 AI 的维护与修改指南

本文是本项目的维护入口。目标是让另一个 AI 在不了解历史对话的情况下，能够安全地阅读、修改、测试和扩展“主图套图 / 详情页套图”流程。

## 1. 项目目标与不可破坏的规则

项目支持两条生成链路：

- 拼多多：保留原有中文文案和单张洗图流程。
- Ozon：MiMo 只负责识别事实、生成待审核的俄语文案和成图后质检；IMG-2 负责把审核后的俄语文字直接绘制进图片。

必须始终遵守以下规则：

1. 不要在后端或前端用模板叠字。Ozon 的俄语文字必须作为精确文案交给 IMG-2，并由 IMG-2 在本次生成中直接绘制。
2. 没有参考图或用户确认的事实，不得写入提示词、文案或图片。尤其禁止自动添加“防刮、无划痕、去污、抗菌、超强清洁”等未确认功效。
3. 用户手动填写的长、宽、高可以只有其中一部分；空字段不能被补齐、推测或显示。尺寸只在规格页写入。
4. Ozon 首图 `oz-main` 必须排在第一张；首图不新增营销标题和副标题。
5. 单张洗图不属于本次套图重构，修改套图时不要顺带改变单张洗图的请求格式或适配器。
6. 参考图索引是 **1-based**，即第一张上传图是 `1`，不能改成 0-based。

## 2. 关键文件

| 文件 | 作用 | 修改时重点 |
| --- | --- | --- |
| `apps/web/components/set-creator/SetCreatorWorkbench.tsx` | 套图工作台、角色列表、风格、参考图用途、事实台账、镜头计划、请求组装 | UI 与 prompt 的第一入口；新增角色时同时更新 `OZON_SHOT_PLANS` |
| `apps/web/lib/set-generation/api.ts` | 前端 API 类型、FormData 请求、MiMo 响应解析、job 快照解析 | 前后端字段必须同步；新增字段要兼容旧 job |
| `apps/api/routes/set_generation.py` | FastAPI 路由、MiMo 分析/文案/QA、参考图筛选、IMG-2 调用、持久化、重试 | 真正的安全边界在这里；不要只依赖前端校验 |
| `apps/api/test_set_generation_route.py` | 后端单元测试 | 每个新字段、路由约束和 QA 规则都应有测试 |
| `data/imagegen/sets/<job_id>/job.json` | 生成任务持久化记录 | 调试角度重复、参考图错配、QA 结果时优先检查此文件 |

## 3. 实际数据流

```text
上传参考图
  ↓
MiMo 图片识别（产品身份、事实、每张图的 visible_view）
  ↓
前端自动/手动分配参考图用途（front/back/side/material/scene...）
  ↓
用户审核候选卖点和俄语文案
  ↓
前端为每个页面生成独立 ShotPlan + reference_indices
  ↓
POST /api/set-generation/jobs
  ↓
后端按页面筛选参考图，编译 Ozon 规则，再调用 Lingke IMG-2
  ↓
MiMo 对成图检查身份、文字、实际视角、景别、场景、动作、plan_match
  ↓
pass / review / regenerate
  ↓
必要时从原始页面计划重新编译独立重拍提示词，不累积上一次的纠错文本
```

## 4. Ozon 页面角色与镜头职责

当前主图套图默认最多 9 个角色。每个角色必须和其他页面有明显视角、距离、画面重心或使用关系差异。

| ID | 页面职责 | 主要视角/景别 | 参考图优先级 | 失败判定重点 |
| --- | --- | --- | --- | --- |
| `oz-main` | 标准首图 | 正面平视，完整商品，商品约 70–82% | front → anchor → overall | 不能出现手、复杂场景或新增营销文字 |
| `oz-feature` | 一个核心卖点 | 与首图反向的 30–40°侧前中近景 | front/side/detail | 不能和首图同方向同距离，不能堆多个卖点 |
| `oz-back` | 背面/反面 | 背面平视或轻微 3/4 中景 | back → side | 没有背面证据时不得伪造背面 |
| `oz-detail` | 材质/结构微距 | 85–105mm 微距，局部占 75% 以上 | material → detail | 不得出现完整正面商品 |
| `oz-specs` | 规格说明 | 一主一辅真实视图或真实部位指向 | dimension → side → front | 没有确认数字时不能写数字；不能伪造第二视图 |
| `oz-howto` | 使用步骤 | 2–4 格连续动作 | scene → front/back | 每格动作不同，不能用一张静态产品图代替 |
| `oz-hand-use` | 手部中景 | 侧前/侧后方中景 | scene → front/back | 必须有自然手部动作，商品不能变成证件照 |
| `oz-lifestyle-wide` | 远景场景 | 24–35mm 环境远景 | scene → front/back | 环境占主导，商品不超过约 35%，不能白底居中 |
| `oz-multiview` | 多角度网格 | 正、背、侧、顶或真实局部网格 | front/back/side/detail | 每格独立可见面，禁止镜像伪造和重复同一角度 |

修改页面角色时，必须同时修改：

1. `OZON_MAIN_OUTPUTS` 或 `OZON_DETAIL_OUTPUTS` 的输出模板；
2. `OZON_SHOT_PLANS` 中的 `view / shotSize / lens / scene / action / productRatio / preferredPurposes / failureConditions`；
3. 后端 `_references_for_output` 的页面 ID 兜底规则（如果页面 ID 新增了特殊关键词）；
4. QA 提示词中对应的失败条件和测试。

## 5. 参考图用途与索引

前端 `ReferenceFile.purpose` 和后端 `ReferenceMeta.purpose` 使用同一组值：

`anchor | front | back | side | overall | detail | material | package | accessory | scene | dimension | other`

MiMo 分析返回 `reference_views`，每项包含：

```json
{
  "index": 2,
  "view": "back",
  "confidence": 92,
  "visible_features": ["可见背面纹理", "黑色绒面"]
}
```

当置信度达到前端阈值时，工作台会自动回填用途；用户可以手动覆盖。生成请求里的每个输出都必须带：

```json
{
  "reference_indices": [2, 3],
  "camera_record": {
    "page_id": "oz-back",
    "view": "背面平视或背面轻微 3/4",
    "shot_size": "中景",
    "lens": "50–70mm",
    "scene": "克制的真实使用背景",
    "action": "展示参考图中真实背面",
    "product_ratio": "50%–65%",
    "failure_conditions": "退回正面或补造不可见背面"
  }
}
```

后端 `_references_for_output` 的优先级是：显式 `reference_indices` 优先；没有显式索引时，才根据页面 ID 和用途标签推断。每页最多传 5 张相关参考图，不能恢复成“所有页统一取前三张”。

## 6. Prompt 编译规则

前端 `buildPrompt()` 负责把以下信息拼成页面提示词：

- 产品名称、品牌、品类；
- 事实台账中允许使用的卖点；
- 手动确认的部分尺寸；
- 当前页面的角色描述；
- 当前页面独立 ShotPlan；
- 用户选择的比例、分辨率和预设风格；
- Ozon 已审核俄语主标题、副标题。

Ozon 页面必须明确写入：

- 只表达当前页面的一个重点；
- 只使用参考图和确认事实；
- 俄语文案逐字绘制，不翻译、不改写、不增删；
- 禁止中文、乱码、伪字母和后台叠字；
- 禁止未确认功效、材质、尺寸、认证、价格、折扣和承诺。

`oz-main` 的文案必须为空；后端还会再次执行 `_ozon_output_copy_problem()`，因此不能只依赖前端拦截。

## 7. MiMo 分析、文案和深度思考开关

MiMo 分析阶段可以接收两个独立开关：

- `ozonProductRecognitionDeepThinking`：只影响产品身份和参考图视角识别；
- `ozonRussianCopyDeepThinking`：只影响俄语文案生成。

不要把两个开关合并为一个全局“深度思考”。用户的需求是：产品识别或俄语失败时可以单独加强，其他流程保持当前速度。

候选卖点流程：

1. 用户填写的候选卖点进入 MiMo 作为待核验线索；
2. MiMo 只能保留有图片/包装证据支持的卖点；
3. 前端事实台账中，`candidate` 来源默认不允许进入最终提示词，用户勾选后才允许；
4. `_UNCONFIRMED_SELLING_POINT_RE` 和提示词双重拦截高风险功效词。

## 8. QA 与自动重试

Ozon QA JSON 至少包含：

```json
{
  "product_consistency": 0,
  "text_accuracy": 0,
  "style_consistency": 0,
  "actual_view": "front|back|side|top|macro|wide|steps|unknown",
  "actual_shot_size": "wide|medium|close|macro|unknown",
  "scene_present": true,
  "action_present": true,
  "plan_match": 0,
  "decision": "pass|review|regenerate",
  "issues": []
}
```

QA 会同时看到本页参考图、本页生成图和最多 3 张前序套图，用来判断“只是换背景但角度、姿态和构图没有变”。

若身份、文字、数字、视角、景别、场景、动作或计划匹配明显不合格，应判为 `regenerate`。重试必须从 `output.spec` 的原始 prompt 和 `camera_record` 重新编译，只附加本次 QA 的纠错目标；不能读取上一次已经附加过的纠错 prompt 再继续追加。

## 9. 持久化与调试

每个任务保存于 `data/imagegen/sets/<job_id>/`：

- `job.json`：任务状态、页面 spec、最终 prompt、参考索引、镜头记录、QA 分数和失败分类；
- `sources/reference-*`：原始参考图；
- `outputs/*.png`：生成结果。

遇到“所有图片角度一样”，先检查每个输出的：

1. `reference_indices` 是否不同；
2. `camera_record.view / shot_size / lens` 是否不同；
3. `generation_prompt` 是否包含当前页面的结构化镜头计划；
4. QA 的 `actual_view`、`actual_shot_size`、`plan_match` 是否记录；
5. 是否触发了 `regenerate`，而不是只显示 `review`。

遇到“Failed to fetch”，先检查浏览器实际访问的 API 地址、API 服务是否运行、响应是否为 JSON；不要直接把它当成 IMG-2 业务错误。遇到灵客图片 URL 400，要确认后端使用的是支持本地参考图的编辑接口，而不是要求公网 URL 的纯生成接口。

## 10. 修改后的最低验证清单

在提交给用户前必须运行：

```powershell
rtk pnpm.cmd --filter @viskit/web typecheck
rtk uv run ruff check apps/api/routes/set_generation.py apps/api/test_set_generation_route.py
rtk uv run python -m unittest apps.api.test_set_generation_route
rtk git diff --check
```

新增页面角色至少增加一个后端测试，覆盖：角色可提交、显式参考图索引被保留、镜头记录被持久化、QA 不匹配会重拍。不要只测试 TypeScript 编译通过。

## 11. 推荐的后续扩展顺序

如果还要继续接近 Meitu/Lovart 的“导演式”体验，建议按以下顺序做：

1. 把 `OZON_SHOT_PLANS` 移到独立的版本化配置文件，允许产品经理调整镜头而不改组件代码；
2. 增加“本页使用哪些参考图”的可视化预览和手动锁定；
3. 把 QA 的 `actual_view / plan_match` 做成结果卡片，方便用户只重拍不合格页面；
4. 在所有页面生成前展示一份可编辑的 ShotPlan，而不是让用户只能看最终 prompt；
5. 只有在结构化计划稳定后，才考虑增加 MiMo 的自由导演模式，并保留 JSON schema 校验和模板兜底。

任何 AI 修改前，先阅读本文件、查看最近一份 `job.json`，再改代码和测试；不要只凭页面截图猜测问题。
