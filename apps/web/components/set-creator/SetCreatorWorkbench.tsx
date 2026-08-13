'use client';

import {
  Box,
  Check,
  ChevronRight,
  CircleAlert,
  Download,
  FileText,
  ImagePlus,
  Layers3,
  LoaderCircle,
  PackageCheck,
  Palette,
  Plus,
  RotateCcw,
  Sparkles,
  UploadCloud,
  WandSparkles,
  X,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { Sidebar } from '@/components/shell/sidebar';
import { Topbar } from '@/components/shell/topbar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { readApiCredentials } from '@/lib/api-credentials';
import {
  type SetAnalysisResult,
  type SetAspectRatio,
  type SetJobSnapshot,
  type SetReferenceMeta,
  type SetReferencePurpose,
  type SetStyleOption,
  analyzeProductImages,
  createSetJob,
  fetchSetJob,
  resolveSetArchiveUrl,
  resolveSetOutputUrl,
  retrySetOutput,
  type SetMarketplace,
  type SetOutputResolution,
} from '@/lib/set-generation/api';
import { cn } from '@/lib/utils';

type SetMode = 'main' | 'detail';

interface SetCreatorWorkbenchProps {
  mode: SetMode;
}

interface OutputTemplate {
  id: string;
  title: string;
  description: string;
  defaultHeadline: string;
  defaultSubtitle: string;
  accent: string;
}

interface CopyOverride {
  headline: string;
  subtitle: string;
  headlineZh?: string;
  subtitleZh?: string;
}

interface ReferenceFile {
  file: File;
  url: string;
  purpose: SetReferencePurpose;
}

type FactSource = 'manual' | 'image' | 'candidate';

interface FactLedgerItem {
  id: string;
  label: string;
  value: string;
  source: FactSource;
  evidence: string;
}

const REFERENCE_PURPOSES: Array<{ id: SetReferencePurpose; label: string }> = [
  { id: 'anchor', label: '商品主锚点' },
  { id: 'front', label: '商品正面' },
  { id: 'back', label: '商品背面' },
  { id: 'side', label: '商品侧面' },
  { id: 'overall', label: '整体/可见面' },
  { id: 'detail', label: '材质细节' },
  { id: 'material', label: '材质微距' },
  { id: 'package', label: '包装与 Logo' },
  { id: 'accessory', label: '配件清单' },
  { id: 'scene', label: '使用场景' },
  { id: 'dimension', label: '尺寸证据' },
  { id: 'other', label: '其他参考' },
];

const REFERENCE_PURPOSE_LABEL = Object.fromEntries(
  REFERENCE_PURPOSES.map((item) => [item.id, item.label])
) as Record<SetReferencePurpose, string>;

interface VisualStyle {
  id: string;
  label: string;
  description: string;
  marketplaces?: readonly SetMarketplace[];
  ozonDirection?: string;
}

const MAIN_OUTPUTS: OutputTemplate[] = [
  {
    id: 'hero',
    title: '白底核心主图',
    description: '搜索首图，完整突出商品本体',
    defaultHeadline: '新品主推',
    defaultSubtitle: '一眼看懂产品核心价值',
    accent: 'from-zinc-100 to-zinc-300',
  },
  {
    id: 'angle',
    title: '45°立体展示',
    description: '同时交代正面、侧面与厚度',
    defaultHeadline: '多角度展示',
    defaultSubtitle: '结构与细节清晰可见',
    accent: 'from-slate-300 to-zinc-500',
  },
  {
    id: 'selling-point',
    title: '核心卖点图',
    description: '一个画面集中表达一个强卖点',
    defaultHeadline: '核心优势',
    defaultSubtitle: '把关键价值说清楚',
    accent: 'from-orange-300 to-rose-500',
  },
  {
    id: 'detail',
    title: '材质细节图',
    description: '纹理、接口、工艺的局部特写',
    defaultHeadline: '细节见品质',
    defaultSubtitle: '真实材质，清晰呈现',
    accent: 'from-stone-300 to-amber-600',
  },
  {
    id: 'lifestyle',
    title: '使用场景图',
    description: '建立真实使用代入感',
    defaultHeadline: '融入日常场景',
    defaultSubtitle: '好产品，自然适配生活',
    accent: 'from-emerald-300 to-cyan-600',
  },
  {
    id: 'specification',
    title: '尺寸规格图',
    description: '清晰展示规格、容量与配置',
    defaultHeadline: '规格一目了然',
    defaultSubtitle: '重要参数清楚展示',
    accent: 'from-blue-300 to-indigo-600',
  },
  {
    id: 'multi-view',
    title: '多角度组合图',
    description: '用网格集中展示多个真实角度',
    defaultHeadline: '多面都经得起细看',
    defaultSubtitle: '正面、侧面、背面完整呈现',
    accent: 'from-violet-300 to-fuchsia-600',
  },
  {
    id: 'brand',
    title: '品牌氛围图',
    description: '统一品牌色与高级视觉调性',
    defaultHeadline: '品牌质感收尾',
    defaultSubtitle: '让产品拥有完整视觉记忆',
    accent: 'from-amber-300 to-red-700',
  },
];

const DETAIL_OUTPUTS: OutputTemplate[] = [
  {
    id: 'detail-hero',
    title: '01 品牌首屏',
    description: '产品定位与第一视觉记忆',
    defaultHeadline: '为更好的体验而来',
    defaultSubtitle: '产品核心价值，一屏说清',
    accent: 'from-orange-300 to-red-700',
  },
  {
    id: 'pain-point',
    title: '02 用户痛点',
    description: '从真实需求建立购买理由',
    defaultHeadline: '你是否也遇到这些问题',
    defaultSubtitle: '从使用困扰切入产品价值',
    accent: 'from-slate-400 to-zinc-800',
  },
  {
    id: 'core-feature',
    title: '03 核心卖点',
    description: '放大最重要的差异化优势',
    defaultHeadline: '核心优势，一眼看见',
    defaultSubtitle: '只表达有图片证据的产品卖点',
    accent: 'from-rose-300 to-orange-600',
  },
  {
    id: 'material',
    title: '04 材质原料',
    description: '用微距和结构表达真实质感',
    defaultHeadline: '真实材质，看得见',
    defaultSubtitle: '纹理、原料与触感清晰呈现',
    accent: 'from-amber-200 to-stone-600',
  },
  {
    id: 'craft',
    title: '05 结构工艺',
    description: '关键部位、做工与设计细节',
    defaultHeadline: '细节之处，更见用心',
    defaultSubtitle: '关键结构与工艺逐一呈现',
    accent: 'from-cyan-300 to-blue-700',
  },
  {
    id: 'function',
    title: '06 功能说明',
    description: '把功能与使用价值视觉化',
    defaultHeadline: '功能不止写出来',
    defaultSubtitle: '用清晰画面解释产品作用',
    accent: 'from-indigo-300 to-purple-700',
  },
  {
    id: 'how-to',
    title: '07 使用步骤',
    description: '按顺序展示真实操作方式',
    defaultHeadline: '简单几步，轻松使用',
    defaultSubtitle: '步骤清晰，上手更轻松',
    accent: 'from-emerald-300 to-teal-700',
  },
  {
    id: 'scene',
    title: '08 使用场景',
    description: '让产品进入用户真实生活',
    defaultHeadline: '适配多种日常场景',
    defaultSubtitle: '真实环境中的产品表现',
    accent: 'from-green-300 to-cyan-700',
  },
  {
    id: 'parameters',
    title: '09 规格参数',
    description: '尺寸、容量、型号与包装清单',
    defaultHeadline: '产品参数清晰可查',
    defaultSubtitle: '购买前需要了解的信息',
    accent: 'from-sky-300 to-blue-800',
  },
  {
    id: 'summary',
    title: '10 总结收尾',
    description: '汇总卖点并完成品牌收束',
    defaultHeadline: '好产品，值得认真选择',
    defaultSubtitle: '核心卖点统一回顾',
    accent: 'from-yellow-300 to-orange-700',
  },
];

const OZON_MAIN_OUTPUTS: OutputTemplate[] = [
  {
    id: 'oz-main',
    title: 'OZ-01 标准首图',
    description: '商品完整清晰，背景与画面情绪由已选视觉风格决定，无新增促销文字与干扰元素',
    defaultHeadline: 'Ozon 商品首图',
    defaultSubtitle: '商品优先，不新增营销文案',
    accent: 'from-zinc-100 to-slate-300',
  },
  {
    id: 'oz-feature',
    title: 'OZ-02 核心卖点',
    description: '只表达一个有证据支持的核心卖点，使用审核后的 MiMo 俄语文案',
    defaultHeadline: 'MiMo 生成俄语标题',
    defaultSubtitle: '根据已确认事实自然表达',
    accent: 'from-sky-300 to-blue-700',
  },
  {
    id: 'oz-back',
    title: 'OZ-03 背面/反面',
    description: '强制使用背面证据，展示商品真实反面结构，不得退回正面目录角度',
    defaultHeadline: 'MiMo 生成俄语标题',
    defaultSubtitle: '仅描述背面可见结构',
    accent: 'from-slate-300 to-zinc-700',
  },
  {
    id: 'oz-detail',
    title: 'OZ-04 材质微距',
    description: '展示参考图中可见的纹理、接口、结构或工艺细节',
    defaultHeadline: 'MiMo 生成俄语标题',
    defaultSubtitle: '仅描述可见细节',
    accent: 'from-stone-300 to-amber-700',
  },
  {
    id: 'oz-specs',
    title: 'OZ-05 尺寸规格',
    description: '仅呈现已确认的尺寸、容量、重量、型号或适配信息',
    defaultHeadline: 'MiMo 生成俄语标题',
    defaultSubtitle: '数字、型号和单位必须准确',
    accent: 'from-indigo-300 to-violet-700',
  },
  {
    id: 'oz-howto',
    title: 'OZ-06 使用步骤',
    description: '用 2–4 格连续动作展示真实使用流程，每格动作必须不同',
    defaultHeadline: 'MiMo 生成俄语标题',
    defaultSubtitle: '按真实操作顺序表达',
    accent: 'from-cyan-300 to-sky-700',
  },
  {
    id: 'oz-hand-use',
    title: 'OZ-07 手部中景',
    description: '用手部或前臂中景呈现真实使用关系，商品不得居中摆拍',
    defaultHeadline: 'MiMo 生成俄语标题',
    defaultSubtitle: '自然动作与商品清晰可见',
    accent: 'from-emerald-300 to-cyan-700',
  },
  {
    id: 'oz-lifestyle-wide',
    title: 'OZ-08 远景场景',
    description: '环境占主导的真实使用远景，商品不超过画面 35%',
    defaultHeadline: 'MiMo 生成俄语标题',
    defaultSubtitle: '真实环境说明适用情境',
    accent: 'from-teal-300 to-emerald-800',
  },
  {
    id: 'oz-multiview',
    title: 'OZ-09 多角度网格',
    description: '正面、背面、侧面与真实局部组成独立视角网格，不重复同一角度',
    defaultHeadline: 'MiMo 生成俄语标题',
    defaultSubtitle: '不同可见面清晰展示',
    accent: 'from-violet-300 to-indigo-800',
  },
];

const OZON_DETAIL_OUTPUTS: OutputTemplate[] = [
  {
    id: 'oz-rich-value', title: '01 商品价值', description: '用已确认事实说明商品是什么及适用情境',
    defaultHeadline: 'MiMo 生成俄语标题', defaultSubtitle: '商品价值与适用情境', accent: 'from-sky-300 to-blue-700',
  },
  {
    id: 'oz-rich-feature', title: '02 核心卖点', description: '展开一个有图片或用户确认信息支持的卖点',
    defaultHeadline: 'MiMo 生成俄语标题', defaultSubtitle: '一屏只讲一个卖点', accent: 'from-blue-300 to-indigo-700',
  },
  {
    id: 'oz-rich-material', title: '03 材质与结构', description: '只展示能够确认的材质、纹理与结构细节',
    defaultHeadline: 'MiMo 生成俄语标题', defaultSubtitle: '不推测不可见材质', accent: 'from-amber-200 to-stone-700',
  },
  {
    id: 'oz-rich-lifestyle', title: '04 使用场景', description: '在合理环境中展示商品的真实使用方式',
    defaultHeadline: 'MiMo 生成俄语标题', defaultSubtitle: '保持商品比例与外观', accent: 'from-emerald-300 to-teal-700',
  },
  {
    id: 'oz-rich-package', title: '05 包装清单', description: '仅展示参考图或已确认信息中的包装与配件',
    defaultHeadline: 'MiMo 生成俄语标题', defaultSubtitle: '不增加不存在的配件', accent: 'from-orange-300 to-rose-700',
  },
  {
    id: 'oz-rich-specs', title: '06 尺寸规格', description: '准确呈现已确认的尺寸、容量、重量、数量与型号',
    defaultHeadline: 'MiMo 生成俄语标题', defaultSubtitle: '数值和单位逐字准确', accent: 'from-violet-300 to-purple-800',
  },
  {
    id: 'oz-rich-howto', title: '07 使用方法', description: '按真实操作顺序说明使用或护理方式',
    defaultHeadline: 'MiMo 生成俄语标题', defaultSubtitle: '只使用已确认步骤', accent: 'from-cyan-300 to-sky-700',
  },
  {
    id: 'oz-rich-faq', title: '08 FAQ 与兼容性', description: '回答可由已确认事实支持的问题；不推测兼容性',
    defaultHeadline: 'MiMo 生成俄语标题', defaultSubtitle: '不编造功能或兼容型号', accent: 'from-slate-300 to-zinc-700',
  },
  {
    id: 'oz-rich-brand', title: '09 品牌与售后', description: '仅呈现参考图或已确认资料中的品牌与售后信息',
    defaultHeadline: 'MiMo 生成俄语标题', defaultSubtitle: '不新增承诺或联系方式', accent: 'from-yellow-300 to-orange-700',
  },
];

function outputsFor(mode: SetMode, platform: SetMarketplace) {
  if (platform === 'ozon') return mode === 'main' ? OZON_MAIN_OUTPUTS : OZON_DETAIL_OUTPUTS;
  return mode === 'main' ? MAIN_OUTPUTS : DETAIL_OUTPUTS;
}

function aspectRatioClass(aspectRatio: SetAspectRatio, compact = false) {
  return cn(
    aspectRatio === '1:1' && 'aspect-square',
    aspectRatio === '2:3' && 'aspect-[2/3]',
    aspectRatio === '3:4' && 'aspect-[3/4]',
    aspectRatio === '9:16' && 'aspect-[9/16]',
    compact && aspectRatio !== '1:1' && 'max-h-[340px]'
  );
}

const STYLES: readonly VisualStyle[] = [
  { id: 'editorial', label: '高级杂志', description: '大留白与精致信息层级' },
  { id: 'minimal', label: '极简产品', description: '干净背景，突出商品本体' },
  { id: 'lifestyle', label: '自然生活', description: '真实场景与柔和光线' },
  { id: 'technology', label: '科技专业', description: '冷色光影与结构化信息' },
  { id: 'luxury', label: '深色轻奢', description: '克制高级，强调材质质感' },
  {
    id: 'ozon-luxe-card',
    label: 'Ozon 轻奢信息卡',
    description: '灰白底、香槟金圆角模块、粗体俄语',
    marketplaces: ['ozon'],
    ozonDirection:
      '参考 Ozon 高级家居信息图：雾灰或浅暖灰背景，深色商品配柔和轮廓光；使用香槟金、蜜桃铜或从产品提取的单一低饱和点缀色。信息以少量大圆角渐变卡片承载，卡片内使用白色简洁图标与粗体无衬线俄语。顶部只保留一个大标题；每张图只解释一个已确认的卖点、规格、安装步骤或使用场景。画面干净克制、留白充足、适合手机阅读；不使用促销贴纸、价格、折扣或密集文字。',
  },
  {
    id: 'ozon-neutral-catalog',
    label: 'Ozon 中性商品图',
    description: '干净背景与真实商品质感，适合大多数日用品和通用品类',
    marketplaces: ['ozon'],
    ozonDirection:
      '使用由商品主色提取的米白、浅灰或低饱和渐变背景，克制留白与柔和自然阴影；以商品本身为视觉重点，减少装饰卡片，适合外观、结构和配件需要清楚辨认的商品。',
  },
  {
    id: 'ozon-tech-clarity',
    label: 'Ozon 科技清晰',
    description: '结构化信息、冷静光影，适合设备、电器、工具与数码品',
    marketplaces: ['ozon'],
    ozonDirection:
      '使用冷灰、石墨、深蓝或产品原生金属色的简洁背景，采用精确侧光和少量线性信息模块；强调真实结构、接口、控制部件和使用逻辑，信息层级清晰但不堆叠科技特效。',
  },
  {
    id: 'ozon-warm-living',
    label: 'Ozon 温暖生活',
    description: '自然居家场景与柔和色彩，适合家居、收纳、厨房和母婴品',
    marketplaces: ['ozon'],
    ozonDirection:
      '使用自然窗光、浅木、暖灰、亚麻或真实居家环境；画面松弛但干净，商品是场景中明确焦点。信息卡保持轻量，强调使用时刻而不是夸张布景。',
  },
  {
    id: 'ozon-natural-care',
    label: 'Ozon 自然护理',
    description: '轻盈留白与柔和材质感，适合个护、美妆、纺织与宠物用品',
    marketplaces: ['ozon'],
    ozonDirection:
      '使用奶油白、柔和粉彩、浅石材或细腻织物背景，漫射自然光突出颜色、触感和洁净感；少量圆角信息模块与细节特写结合，整体轻盈、可信、适合移动端阅读。',
  },
  {
    id: 'ozon-bold-graphic',
    label: 'Ozon 高对比图文',
    description: '强主色与克制图形信息，适合运动、汽车用品、工具和高辨识商品',
    marketplaces: ['ozon'],
    ozonDirection:
      '从产品提取一深一浅两种真实配色形成高对比背景，使用清晰几何分区和少量大字号俄语；保持商品轮廓与真实材质可辨，不使用价格贴纸、促销爆炸图形或过度特效。',
  },
];

const OUTPUT_RESOLUTIONS: Array<{
  id: SetOutputResolution;
  label: string;
  description: string;
}> = [
  { id: '1K', label: '1K 快速预览', description: '生成更快，适合先确认构图与图中文字' },
  { id: '2K', label: '2K 推荐', description: '清晰度与生成速度平衡，适合常规上架' },
  { id: '4K', label: '4K 细节优先', description: '适合纹理、规格与放大查看，生成时间更长' },
];

const ASPECT_RATIOS: Array<{
  id: SetAspectRatio;
  label: string;
  description: string;
}> = [
  { id: '1:1', label: '1:1 正方形', description: '商品卡主图与通用方图' },
  { id: '2:3', label: '2:3 竖版', description: '详情页与竖版商品信息图' },
  { id: '3:4', label: '3:4 竖版', description: '更紧凑的电商详情构图' },
  { id: '9:16', label: '9:16 长竖版', description: '移动端长屏与沉浸式展示' },
];

// 套图不是单张洗图：每个角色必须承担不同的镜头任务，避免 IMG-2 为了
// 保持商品一致性而反复选择最安全的正面三分之四角度。
const SET_CAMERA_DIRECTIONS: Record<string, string> = {
  hero: '正面或 5–15 度微偏正面、平视全景；选择参考图中最清晰的完整角度，作为全套唯一的目录主视角。',
  angle: '与首图不同一侧的 25–35 度三分之四中景；同时呈现前面和一个侧面，用真实轮廓表现厚度，不强行拉成 45 度。',
  'selling-point': '选择卖点所在一侧的 30–45 度中近景；商品偏一侧，另一侧留文字区；若卖点位于正面，改用轻微俯/仰视而不是重做首图。',
  detail: '85–100mm 等效微距局部：只拍一个真实可见的接口、纹理、按键、边缘或工艺部位；不出现完整商品。',
  lifestyle: '真实使用时刻的 35–55mm 等效侧前或侧后方中景；优先让使用关系而不是产品正面成为画面重点。',
  specification: '优先使用参考图中已存在的正视、侧视或俯视；只有两个角度都可见时才做双视图，否则以一个真实视图加局部尺寸指向。',
  'multi-view': '三到四格角度矩阵：先放参考图真实存在的正面、侧面、顶部、背面；缺失角度用真实局部或包装细节替代，绝不补造不可见背面。',
  brand: '50–70mm 等效的远景环境英雄镜头，低于或略高于商品视线；完整商品不居中，利用环境形成收尾感。',
  'detail-hero': '35–50mm 等效、15–25 度轻侧英雄镜头；完整商品但保持自然透视和单一明确画面重心，不用夸张低机位。',
  'pain-point': '先展示真实问题区域或使用环境，再在边侧给出商品/部位；画面不以静态商品肖像为核心。',
  'core-feature': '使用与首屏不同一侧的 30–40 度近景，卖点部位清晰对焦；若只有正面证据，用正面局部裁切加结构引导。',
  material: '90–105mm 等效微距，单一材质或表面细节清晰占画面；用景深而不是虚构切面表现质感。',
  craft: '30–60 度俯视或侧后方近景，专注接缝、接口、按键、封边或连接结构；参考图无此部位则不生成该部位。',
  function: '侧视或斜俯视的功能发生瞬间，动作与真实功能部位同时入镜；不以静态正面商品代替功能演示。',
  'how-to': '2–4 格连续操作近景，固定观看方向和光线；每格只变化一个真实动作，按自然顺序推进。',
  scene: '24–35mm 等效宽景、侧后或斜侧视角；环境说明使用情境，商品不超过画面 40%，只在必要时出现手部或人物。',
  parameters: '一张真实主视图配一张真实补充视图；参数线只指向能在画面中确认的对应部位，不能用虚构轮廓示意。',
  summary: '50mm 等效的远景侧前方或俯视收尾构图；可组合 2–3 个已确认小细节，但不重复首屏、卖点或规格页面。',
  'oz-main': '正面或 5–15 度微偏正面、平视全景；选参考图最清晰完整角度，背景和光线跟随已选风格，不增加营销文字。',
  'oz-feature': '选择卖点所在一侧的 30–40 度中近景，商品偏向画面一侧、俄语信息在另一侧；不可复用 oz-main 的目录构图。',
  'oz-detail': '85–100mm 等效微距，只展示一个参考图可确认的纹理、接口、边缘或结构；禁止完整商品和虚构内部构造。',
  'oz-specs': '参考图已有正侧/俯视时才使用双视图；否则用单一真实视图加真实部位指向，数字和单位不脱离商品。',
  'oz-lifestyle': '35–55mm 等效侧前或侧后方中景，呈现真实使用关系；商品不居中，不做棚拍式目录主图。',
  'oz-rich-value': '35–50mm 等效、15–25 度轻侧完整商品镜头，留出环境和信息阅读区，不用标准正面主图。',
  'oz-rich-feature': '与价值页相反方向的 30–40 度近景，卖点部位精准对焦；若参考图不支持该侧面，使用同侧不同高度/距离。',
  'oz-rich-material': '90–105mm 等效极近微距，只呈现可确认的纹理、表面或结构；禁止完整商品与无依据材质。',
  'oz-rich-lifestyle': '24–35mm 等效宽景，采用侧面或侧后方观察角度，让真实环境解释使用方式。',
  'oz-rich-package': '顶部俯视或 25–35 度开箱平铺，只呈现参考图或已确认清单中的包装和配件；不凭空增加物品。',
  'oz-rich-specs': '一主一辅技术视图，优先真实正/侧/俯视素材；参数只能连接到画面可确认位置。',
  'oz-rich-howto': '2–4 格连续操作近景，动作连贯但每格独立清晰；参考图无操作依据时只展示可确认的装配/开合动作。',
  'oz-rich-faq': '40–55mm 等效侧前中景，商品避开中心并留阅读区；用不同高度和画面重心避开卖点页的重复。',
  'oz-rich-brand': '50–70mm 等效远景氛围收尾，真实环境与商品轮廓共同入镜；不用白底正面或任何前页主构图。',
};

interface SetVisualBlueprint {
  framing: string;
  setting: string;
  lighting: string;
  productScale: string;
  antiRepeat: string;
}

// 参考开源电商工作流的六槽提示词：商品身份（下方统一锁定）、镜头、构图、
// 环境、光线、商品占比和禁止项。这里仅供套图生成调用，不会影响单张洗图。
const SET_VISUAL_BLUEPRINTS: Record<string, SetVisualBlueprint> = {
  hero: { framing: '中心对称、干净留白', setting: '跟随所选风格的无干扰背景', lighting: '高调柔光与自然接地阴影', productScale: '70%–82%', antiRepeat: '后续页面不得再使用正面、平视、中心对称的三项组合' },
  angle: { framing: '对角线构图，产品偏左或偏右', setting: '专业但不抢主体的简洁背景', lighting: '一侧主光加轻微轮廓光', productScale: '55%–68%', antiRepeat: '相对首图切换方向、机位高度和画面重心至少两项' },
  'selling-point': { framing: '商品与信息区约 6:4 分栏', setting: '与产品主色呼应的简洁信息背景', lighting: '柔和侧光突出卖点部位', productScale: '45%–58%', antiRepeat: '与立体展示不可同时复用同侧、同高度和同距离' },
  detail: { framing: '单一局部填满画面，不放全品', setting: '极简无干扰背景', lighting: '掠射光突出纹理或边缘', productScale: '真实局部占 75% 以上', antiRepeat: '禁止完整商品、产品轮廓主视角和虚构剖面' },
  lifestyle: { framing: '环境先行的三分法构图', setting: '与品类匹配的真实使用环境', lighting: '自然窗光或真实场景光', productScale: '25%–40%', antiRepeat: '禁止棚拍白底、商品居中和无使用关系的摆拍' },
  specification: { framing: '一主一辅真实视图，参数留在外圈', setting: '干净浅色技术信息背景', lighting: '均匀无强反射的棚拍光', productScale: '主视图 45%–55%，补充视图 20%–30%', antiRepeat: '没有第二真实视图时不得伪造双视图或未确认参数' },
  'multi-view': { framing: '三或四栏等宽网格', setting: '统一白灰背景', lighting: '统一柔光', productScale: '每格 55%–68%', antiRepeat: '每格必须改变可见面或拍摄距离；不可见面改为真实局部/包装细节' },
  brand: { framing: '低机位留景英雄构图', setting: '与品牌色匹配的高级氛围环境', lighting: '有方向的柔和主光与轮廓光', productScale: '40%–55%', antiRepeat: '禁止白底正面与首图重复' },
  'detail-hero': { framing: '不对称英雄构图，留出标题区', setting: '有质感但简洁的品牌环境', lighting: '低对比的方向性柔光', productScale: '55%–65%', antiRepeat: '禁止标准正面首图构图' },
  'pain-point': { framing: '问题情境优先，产品作为解决线索', setting: '真实问题发生的环境', lighting: '自然环境光，不制造夸张效果', productScale: '20%–40%', antiRepeat: '禁止商品居中正面大展示' },
  'core-feature': { framing: '商品与单一卖点部位形成视觉关联', setting: '克制的信息图背景', lighting: '侧向重点光', productScale: '50%–60%', antiRepeat: '禁止与首屏同侧、同距离、同画面重心' },
  material: { framing: '材质局部微距，可配小范围结构切面', setting: '无杂物纯净背景', lighting: '微距掠射柔光', productScale: '局部占 75% 以上', antiRepeat: '禁止完整产品照' },
  craft: { framing: '俯拍或侧后方结构近景', setting: '浅色工艺展示背景', lighting: '均匀定向光，清晰呈现接缝/接口', productScale: '真实结构占 65%–80%', antiRepeat: '禁止平视正面' },
  function: { framing: '动作或功能部位为焦点', setting: '真实、简洁的使用环境', lighting: '自然侧光', productScale: '40%–55%', antiRepeat: '禁止静态正面产品肖像式构图' },
  'how-to': { framing: '2–4 格同方向连续步骤', setting: '真实操作台面或使用环境', lighting: '连续一致的柔光', productScale: '每格 40%–55%', antiRepeat: '每格仅改变一个真实动作；没有动作证据时不编造操作' },
  scene: { framing: '宽幅三分法生活场景', setting: '真实、合理、与商品匹配的室内或户外', lighting: '自然环境光', productScale: '25%–40%', antiRepeat: '禁止主图式居中大商品、无关联道具和不合理人物行为' },
  parameters: { framing: '一主一辅技术视图加指向线', setting: '干净参数卡背景', lighting: '无反光均匀棚拍光', productScale: '主视图 45%–55%，补充视图 20%–30%', antiRepeat: '禁止场景化主图、未确认规格和虚构轮廓示意' },
  summary: { framing: '远景收尾或 2–3 个小细节组合', setting: '统一品牌氛围背景', lighting: '柔和收束光影', productScale: '35%–50%', antiRepeat: '禁止重做首屏、卖点页或规格页的主构图' },
  'oz-main': { framing: '中心对称，完整商品', setting: '跟随已选视觉风格的简洁背景，不喧宾夺主', lighting: '跟随已选风格的自然柔光与真实阴影', productScale: '70%–82%', antiRepeat: 'Ozon 全套仅此页使用目录主视角；不新增营销文字' },
  'oz-feature': { framing: '商品一侧、俄语信息另一侧', setting: '跟随已选预设的信息背景', lighting: '柔和侧光', productScale: '45%–58%', antiRepeat: '与 oz-main 切换方向、距离和画面重心至少两项' },
  'oz-detail': { framing: '单一微距细节占满画面', setting: '低干扰浅色或深色质感背景', lighting: '掠射轮廓光', productScale: '真实局部占 75% 以上', antiRepeat: '禁止全品正面、不可见内部构造和伪材质' },
  'oz-specs': { framing: '一主一辅真实技术视图', setting: '克制的参数信息卡背景', lighting: '均匀无反射棚拍光', productScale: '主视图 45%–55%，补充视图 20%–30%', antiRepeat: '没有第二真实视图时不得伪造双视图；禁止未确认数字' },
  'oz-lifestyle': { framing: '环境三分法中景', setting: '合理真实的使用空间', lighting: '自然窗光', productScale: '25%–40%', antiRepeat: '禁止白底、正面居中和只摆放不使用的场景' },
  'oz-rich-value': { framing: '低机位不对称完整商品镜头', setting: '与品类对应的简洁氛围环境', lighting: '柔和主光与轻轮廓光', productScale: '50%–60%', antiRepeat: '禁止标准正面主图' },
  'oz-rich-feature': { framing: '反向 45 度近景加信息留白', setting: '轻奢信息卡背景', lighting: '一侧柔光突出结构', productScale: '50%–60%', antiRepeat: '禁止重复价值页的方向和重心' },
  'oz-rich-material': { framing: '材质或结构极近微距', setting: '无干扰质感背景', lighting: '掠射微距光', productScale: '局部占 75% 以上', antiRepeat: '禁止完整商品' },
  'oz-rich-lifestyle': { framing: '侧面或侧后方宽景', setting: '真实生活使用环境', lighting: '自然环境光', productScale: '30%–45%', antiRepeat: '禁止棚拍正面' },
  'oz-rich-package': { framing: '俯视/30 度开箱平铺', setting: '干净桌面或包装背景', lighting: '均匀顶侧柔光', productScale: '物品完整且间隔清晰', antiRepeat: '禁止增添参考图没有的配件或把不可见配件补进画面' },
  'oz-rich-specs': { framing: '一主一辅真实技术视图', setting: '高可读参数信息图背景', lighting: '中性均匀棚拍光', productScale: '主视图 45%–55%，补充视图 20%–30%', antiRepeat: '禁止复用包装页或主图角度；缺少真实侧面时改为局部细节' },
  'oz-rich-howto': { framing: '2–4 格操作过程近景', setting: '真实操作环境', lighting: '连续一致自然光', productScale: '每格 40%–55%', antiRepeat: '每格必须展示不同真实动作；没有依据时不得补造复杂操作' },
  'oz-rich-faq': { framing: '非居中侧前中景，留出阅读区', setting: '极简信息卡背景', lighting: '低对比柔光', productScale: '40%–50%', antiRepeat: '禁止复用卖点页的 45 度和布局' },
  'oz-rich-brand': { framing: '远景氛围收尾镜头', setting: '统一的品牌环境', lighting: '温和高级的轮廓光', productScale: '35%–50%', antiRepeat: '禁止白底正面或重复其他详情页构图' },
};

// 每一页还需要回答“这一屏到底在讲什么、怎么组织信息”。这层指令必须和
// 镜头蓝图一起给模型，避免只换文案却重复同一张产品肖像。
const SET_PAGE_DIRECTIVES: Record<string, string> = {
  hero: '先让用户一眼认出商品。只放一个完整商品主视觉，标题区与商品边缘留出安全距离；不把首图做成参数表、拼贴图或场景图。',
  angle: '展示与首图不同的一面：用真实可见侧面交代厚度、转角或结构关系；文字只做轻量说明，不遮住轮廓。',
  'selling-point': '本页只证明一个卖点。画面中必须能看到该卖点对应的真实部位或使用结果；信息区服务于该部位，不能罗列多个没有画面证据的优势。',
  detail: '把一个可验证细节拍成可阅读的证据：纹理、接缝、按键、接口或边缘只能选其一；若参考图没有该细节，改拍已有可见细节，不虚构内部结构。',
  lifestyle: '让环境解释产品如何被使用。先建立真实空间和使用关系，再安排商品；不要把商品放在正中央摆拍，也不要让人物出现不合逻辑的动作。',
  specification: '以实物视图作为规格依据，再用少量指向线关联对应部位。只有已确认的数字、型号和单位才能进入版面；证据不足时改成“可见结构说明”，不补数字。',
  'multi-view': '把真实可见面拆成三到四格独立视图。每格必须改变可见面、拍摄高度或裁切范围；没有背面证据时使用局部或包装细节替代，绝不合成背面。',
  brand: '作为整套收尾页，用环境、色彩和留白建立品牌记忆。商品不是证件照式居中主角，不重复首图、卖点或规格页的版式。',
  'detail-hero': '开场先说清产品定位和第一价值。完整商品与标题形成明确主次，保留一处安静的阅读区；不要在首屏塞入多项参数或多个卖点。',
  'pain-point': '从一个真实、可由商品解决的使用困扰切入。问题情境在前、商品或对应部位在后；不要用夸张的前后对比、脏乱恐吓或无法证实的效果。',
  'core-feature': '只聚焦一个差异化功能。用动作、结构或局部特写证明该功能存在，标题紧贴视觉证据；不复用开场同侧、同高度、同距离的商品姿态。',
  material: '用微距表达一项可见材质或表面细节，景深、反射和触感都要服务真实纹理；禁止把未知材质说成某种高级材料，也禁止出现完整正面商品。',
  craft: '把工艺落实到一个实际结构节点，例如接缝、连接处、封边、按钮或开合处。画面要能看清节点如何连接，不要用抽象光效代替真实工艺。',
  function: '用一个真实发生的操作瞬间解释功能：动作、受力对象和功能部位要同时可见；不能只放静态产品正面再声称它正在工作。',
  'how-to': '用二到四格连续步骤说明同一件事，每格只推进一个动作，并保持方向与光线连续；没有操作证据时只展示可确认的开合、装配或放置动作。',
  scene: '以真实生活空间为主角，用中远景说明适用情境；商品占比受控，不得以白底或中央大商品替代真实场景，也不得编造不合理的使用者行为。',
  parameters: '参数页必须“物实对应”：主视图、辅助视图与标注线均指向可见部位；未知尺寸、重量、型号、容量、清单一律留空，不得用模板文案填充。',
  summary: '最后一页只回收整套已经证明过的核心价值，用远景或小细节组合结束；不新增未经确认的新承诺，不重复首屏的正面英雄构图。',
  'oz-main': 'Ozon 商品卡首图只承担“清晰识别商品”的任务：一个完整真实商品、干净背景和足够留白。背景可随所选风格变化，但不能有新增营销文字、价格、折扣、角标、CTA 或复杂拼贴。',
  'oz-feature': '只讲一个已确认卖点：真实商品或对应部位在一侧，俄语标题和副标题在另一侧的安全阅读区。标题是唯一视觉语言焦点，不能堆叠图标、参数和多个卖点。',
  'oz-detail': '把一个参考图可见的纹理、边缘、接口或结构放大至主画面。俄语文案只能解释该可见细节；不得出现完整商品、未知内部结构或“看似高级”的虚构材质。',
  'oz-specs': '规格信息要从可见证据开始：优先一主一辅真实视图，用简洁指向线连接实物部位。没有确认的尺寸、重量、型号或单位，绝不写入俄语文案或图中。',
  'oz-lifestyle': '以真实居家/使用环境讲使用情境。商品以侧前或侧后角度进入场景、占比受控，俄语信息轻量且可读；不得退化为白底正面商品图。',
  'oz-rich-value': 'Rich Content 开场先解释“这是什么、适合什么情境”，只使用已确认事实。完整商品采用非对称轻侧英雄镜头，标题区和商品区有清晰主次。',
  'oz-rich-feature': '一屏只证明一个核心卖点。与价值页使用相反方向或不同机位，把真实功能部位对焦；俄语文案逐字准确，但不写画面无法支撑的功效。',
  'oz-rich-material': '采用极近微距，真实材质、纹理或结构细节占绝大部分画面。不要出现完整商品，不猜测材料成分，不用虚假剖面或 CGI 爆炸图。',
  'oz-rich-lifestyle': '用侧面或侧后方宽景把商品放回真实生活流程。环境应解释为什么在这里使用，商品不可居中摆拍，人物若出现只做自然且合理的动作。',
  'oz-rich-package': '用俯视或三十度开箱/平铺清楚交代包装和已确认配件。物品之间留足间隔，并逐一保持真实数量；不添加参考图和确认资料之外的附件。',
  'oz-rich-specs': '技术信息采用一主一辅真实视图：只有能连接到可见部位的参数才允许出现。不能为了凑版面生成数字、型号、单位、兼容范围或尺寸。',
  'oz-rich-howto': '两到四格连续真实操作，同一观看方向下每格只变化一个步骤。文案与对应步骤邻近，禁止用一张静态产品图冒充操作流程。',
  'oz-rich-faq': '选择一项能被确认事实回答的问题，采用侧前中景和清晰阅读区。不能写推测性兼容、售后、保修或性能承诺，也不要复刻卖点页的角度。',
  'oz-rich-brand': '以远景氛围收尾，把已建立的色彩、环境和商品轮廓统一起来。只回顾已确认价值，不出现新承诺、联系方式、促销信息或白底正面主图。',
};

// 仅供 IMG-2 理解的自然语言页面角色。操作台内的 OZ-01 / OZ-02 编号
// 只用于用户定位，不能作为发给模型的“图片角色”。
const SET_MODEL_ROLE_LABELS: Record<string, string> = {
  hero: '商品目录主视觉：一眼识别完整商品',
  angle: '立体展示页：用真实侧面补充商品结构',
  'selling-point': '单一卖点信息图：用画面证明一个核心价值',
  detail: '可验证细节特写：放大一个真实结构或纹理',
  lifestyle: '真实使用场景图：用环境解释使用关系',
  specification: '实物规格说明图：仅标注已确认信息',
  'multi-view': '多视角对照图：展示真实可见面',
  brand: '品牌氛围收尾图：统一视觉记忆',
  'detail-hero': '详情页开场主视觉：说明产品定位',
  'pain-point': '需求情境页：从真实困扰切入',
  'core-feature': '单一核心功能说明图',
  material: '真实材质或表面细节特写',
  craft: '关键结构与工艺细节说明图',
  function: '真实功能发生瞬间说明图',
  'how-to': '连续操作步骤说明图',
  scene: '真实适用场景图',
  parameters: '实物参数与部位对应说明图',
  summary: '核心价值回顾收尾图',
  'oz-main': 'Ozon 商品卡首图：清晰识别完整商品，不添加营销文字',
  'oz-feature': 'Ozon 单一核心卖点信息图：商品或真实卖点部位与俄语信息分区展示',
  'oz-detail': 'Ozon 可验证细节特写图：放大一个真实纹理、边缘、接口或结构',
  'oz-specs': 'Ozon 实物规格说明图：只呈现已确认且能对应实物的信息',
  'oz-lifestyle': 'Ozon 真实使用场景图：在合理环境中表现商品使用关系',
  'oz-rich-value': 'Ozon Rich Content 价值开场图：说明商品及其适用情境',
  'oz-rich-feature': 'Ozon Rich Content 单一卖点证明图',
  'oz-rich-material': 'Ozon Rich Content 材质或结构微距证据图',
  'oz-rich-lifestyle': 'Ozon Rich Content 真实生活使用场景图',
  'oz-rich-package': 'Ozon Rich Content 包装与已确认配件清单图',
  'oz-rich-specs': 'Ozon Rich Content 实物规格对应图',
  'oz-rich-howto': 'Ozon Rich Content 连续操作步骤图',
  'oz-rich-faq': 'Ozon Rich Content 已确认事实问答说明图',
  'oz-rich-brand': 'Ozon Rich Content 品牌氛围收尾图',
};

const SET_VIEW_AUTHENTICITY_RULE =
  '视角真实性：只使用参考图中可确认的可见面、结构和配件。若目标角度没有参考依据，不得补造背面、底部、内部或隐藏结构；改用同一真实可见面的不同距离、高度、裁切或真实局部。';

function describeSetVisualBlueprint(id: string) {
  const blueprint = SET_VISUAL_BLUEPRINTS[id];
  const pageDirective = SET_PAGE_DIRECTIVES[id]
    ?? '本页只承担一个清晰的叙事任务，镜头、构图与文字均服务于该任务，不重复全套其他页面。';
  const camera = SET_CAMERA_DIRECTIONS[id]
    ?? '采用与标准正面主图不同的明确镜头角度，按页面角色安排构图。';
  if (!blueprint) return `本页导演说明：${pageDirective}\n镜头：${camera}`;
  return [
    `本页导演说明：${pageDirective}`,
    `镜头：${camera}`,
    `构图：${blueprint.framing}`,
    `环境：${blueprint.setting}`,
    `光线：${blueprint.lighting}`,
    `商品占比：${blueprint.productScale}`,
    `防重复：${blueprint.antiRepeat}`,
    SET_VIEW_AUTHENTICITY_RULE,
  ].join('\n');
}

const PRODUCT_CATEGORY_GROUPS = [
  {
    label: '家居生活',
    items: ['家居日用', '家纺布艺', '收纳整理', '清洁工具', '厨房用品', '餐饮具', '家装建材', '灯具照明'],
  },
  {
    label: '食品个护',
    items: ['食品饮料', '生鲜果蔬', '粮油调味', '零食坚果', '茶酒饮品', '保健食品', '美妆护肤', '彩妆香水', '个护清洁', '美发护发', '美容仪器'],
  },
  {
    label: '服饰配件',
    items: ['服装鞋包', '内衣袜品', '箱包皮具', '珠宝配饰', '钟表眼镜'],
  },
  {
    label: '数码家电',
    items: ['手机通讯', '电脑办公', '数码配件', '智能设备', '影音电器', '生活电器', '大家电'],
  },
  {
    label: '母婴户外',
    items: ['母婴用品', '玩具乐器', '宠物用品', '运动户外', '汽车用品', '摩托装备'],
  },
  {
    label: '办公健康',
    items: ['图书文具', '办公耗材', '医疗保健', '成人情趣', '园艺种植', '礼品工艺'],
  },
] as const;

const PRODUCT_CATEGORIES = PRODUCT_CATEGORY_GROUPS.flatMap((group) => group.items);
const CJK_TEXT_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const CYRILLIC_TEXT_RE = /[\u0400-\u04ff]/;

function ozonCopyProblem(copy: CopyOverride | undefined) {
  if (!copy) return '缺少俄语文案';
  for (const [label, value] of [
    ['主标题', copy.headline],
    ['副标题', copy.subtitle],
  ] as const) {
    if (CJK_TEXT_RE.test(value)) return `${label}含有中文字符`;
    if (!CYRILLIC_TEXT_RE.test(value)) return `${label}未包含俄语西里尔字母`;
  }
  return null;
}

type DimensionUnit = 'mm' | 'cm';

function confirmedDimensionText(
  length: string,
  width: string,
  height: string,
  unit: DimensionUnit
) {
  const values = [
    ['长', length.trim()],
    ['宽', width.trim()],
    ['高', height.trim()],
  ] as const;
  const filled = values.filter(([, value]) => value);
  if (!filled.length) return '';
  if (!filled.every(([, value]) => /^\d+(?:\.\d+)?$/.test(value) && Number(value) > 0)) {
    return null;
  }
  return filled.map(([label, value]) => `${label}：${value} ${unit}`).join('；');
}

function inferUsageScene(productName: string, category: string, sellingPoints: string) {
  const context = `${productName} ${category} ${sellingPoints}`.toLowerCase();
  if (/(擦车|洗车|汽车清洁|车巾|汽车用品|car|auto)/i.test(context)) {
    return '自动采用真实洗车/汽车美容环境：手部佩戴或拿着该擦车用品，正在擦拭湿润的汽车车身或车窗表面；使用动作自然，商品与动作清晰可见，车辆只作为环境背景。不得凭空增加防刮、无划痕、去污、抗菌等未确认功效。';
  }
  if (/(清洁|清洗|拖把|抹布|刷子|clean)/i.test(context)) {
    return '自动采用与该清洁用品匹配的真实清洁环境和动作，让商品正在被合理使用；只表现可见动作，不添加未确认的清洁效果或性能承诺。';
  }
  if (/(厨房|餐具|烹饪|厨具)/i.test(context)) {
    return '自动采用真实厨房使用环境，让商品处于合理的烹饪、备餐或收纳动作中；不得添加图片和确认事实之外的食材、功能或安全承诺。';
  }
  if (/(宠物|猫|狗|犬|猫咪)/i.test(context)) {
    return '自动采用真实宠物生活环境，让商品与宠物护理、喂养或互动动作建立自然关系；不得虚构医疗、护理功效或宠物行为。';
  }
  if (/(运动|健身|户外|瑜伽|跑步)/i.test(context)) {
    return '自动采用与商品匹配的真实运动或户外环境，让商品处于合理使用动作中；不得添加未确认的防护、性能或安全承诺。';
  }
  return '根据已识别的产品名称、品类、卖点和参考图可见用途，自动选择最合理的真实使用环境与动作。场景参考图是可选增强项；没有场景图时不得停留在白底证件照，也不得凭常识添加未确认功效。';
}

interface ShotPlan {
  view: string;
  shotSize: string;
  lens: string;
  scene: string;
  action: string;
  productRatio: string;
  preferredPurposes: SetReferencePurpose[];
  failureConditions: string;
}

const OZON_SHOT_PLANS: Record<string, ShotPlan> = {
  'oz-main': { view: '正面平视或 5–15° 轻微侧前', shotSize: '完整商品全景', lens: '50–70mm', scene: '干净的风格化棚拍背景', action: '无人物、无手部', productRatio: '70%–82%', preferredPurposes: ['front', 'anchor', 'overall'], failureConditions: '出现新增营销文字、手部、复杂场景或复用到其他页面的目录构图即失败' },
  'oz-feature': { view: '与首图相反方向的 30–40° 侧前', shotSize: '中近景', lens: '50–70mm', scene: '与品类匹配的信息背景', action: '只让一个已确认卖点对应部位可见', productRatio: '45%–58%', preferredPurposes: ['front', 'side', 'anchor', 'detail'], failureConditions: '与首图同方向同距离，或同时堆叠多个卖点即失败' },
  'oz-back': { view: '背面平视或背面轻微 3/4', shotSize: '中景', lens: '50–70mm', scene: '克制的真实使用背景或棚拍背景', action: '明确展示参考图中的真实背面', productRatio: '50%–65%', preferredPurposes: ['back', 'side', 'overall'], failureConditions: '退回正面、补造不可见背面或背面不占主画面即失败' },
  'oz-detail': { view: '真实材质或结构的极近微距', shotSize: '微距', lens: '85–105mm macro', scene: '低干扰质感背景', action: '只展示一个真实局部', productRatio: '局部 75% 以上', preferredPurposes: ['material', 'detail', 'back', 'front'], failureConditions: '出现完整商品、标准正面或虚构剖面材质即失败' },
  'oz-specs': { view: '真实正面/侧面/俯视技术视图', shotSize: '一主一辅技术视图', lens: '70–85mm', scene: '参数信息卡背景', action: '标注线只连接已确认尺寸与真实部位', productRatio: '主视图 45%–55%', preferredPurposes: ['dimension', 'side', 'front', 'anchor'], failureConditions: '出现未确认数字、伪造第二视图或参数脱离商品即失败' },
  'oz-howto': { view: '固定观察方向的 2–4 格连续近景', shotSize: '操作近景', lens: '50mm', scene: '与产品用途匹配的真实操作环境', action: '每格只推进一个不同动作', productRatio: '每格 40%–65%', preferredPurposes: ['scene', 'front', 'back', 'anchor'], failureConditions: '用同一张静态商品图代替步骤、动作重复或顺序不合理即失败' },
  'oz-hand-use': { view: '侧前或侧后方手部/前臂视角', shotSize: '中景', lens: '35–50mm', scene: '品类对应的真实使用空间', action: '手部自然持握、佩戴或操作商品', productRatio: '35%–50%', preferredPurposes: ['scene', 'front', 'back', 'anchor'], failureConditions: '商品居中棚拍、没有手部动作或人物抢夺主体即失败' },
  'oz-lifestyle-wide': { view: '侧后或斜侧观察视角', shotSize: '环境远景', lens: '24–35mm wide', scene: '环境占主导的真实使用场所', action: '人物只做符合品类的自然动作', productRatio: '20%–35%', preferredPurposes: ['scene', 'front', 'back', 'anchor'], failureConditions: '白底、商品居中超过 40%、没有环境关系或变成中近景即失败' },
  'oz-multiview': { view: '正面、背面、侧面、顶部或真实局部网格', shotSize: '3–5 格独立视图', lens: '50–85mm', scene: '统一低干扰背景', action: '每格展示不同可见面', productRatio: '每格主体完整清晰', preferredPurposes: ['front', 'back', 'side', 'anchor', 'overall', 'detail'], failureConditions: '重复同一角度、镜像伪造背面或补造隐藏结构即失败' },
};

function describeShotPlan(outputId: string) {
  const plan = OZON_SHOT_PLANS[outputId];
  if (!plan) return '';
  return `【结构化拍摄计划】\n目标视角：${plan.view}\n目标景别：${plan.shotSize}\n镜头：${plan.lens}\n场景：${plan.scene}\n动作：${plan.action}\n商品占比：${plan.productRatio}\n失败条件：${plan.failureConditions}`;
}

function buildPrompt(
  mode: SetMode,
  platform: SetMarketplace,
  aspectRatio: SetAspectRatio,
  active: OutputTemplate,
  style: VisualStyle,
  copy: CopyOverride,
  productName: string,
  brand: string,
  category: string,
  sellingPoints: string,
  confirmedDimensions: string,
  resolution: SetOutputResolution
) {
  const ratio = ASPECT_RATIOS.find((item) => item.id === aspectRatio)?.label ?? aspectRatio;
  const product = productName.trim() || '上传图片中的产品';
  const brandText = brand.trim() || '图片中识别到的品牌';
  const pointText = sellingPoints.trim() || '仅使用图片中可验证的核心卖点';
  const usageScene = inferUsageScene(productName, category, sellingPoints);
  const visualBlueprint = `${describeSetVisualBlueprint(active.id)}\n${describeShotPlan(active.id)}`;
  const modelRole = SET_MODEL_ROLE_LABELS[active.id] ?? active.description;
  if (platform === 'ozon') {
    const styleDirection = style.ozonDirection ?? style.description;
    const russianDimensions = confirmedDimensions
      ? confirmedDimensions
        .replaceAll('长：', 'Длина: ')
        .replaceAll('宽：', 'Ширина: ')
        .replaceAll('高：', 'Высота: ')
        .replaceAll('；', '; ')
      : '';
    const mainImageRule = active.id === 'oz-main'
      ? '这是商品卡片首屏：商品完整、清晰、醒目，背景与光线严格跟随已选视觉风格；除商品原包装已有文字外，不新增营销文字、折扣、角标或 CTA。'
      : '把已审核俄语文案清晰排入画面，保持手机端易读，文字不得遮挡商品。';
    const exactCopy = active.id === 'oz-main'
      ? '无。不得新增任何营销标题、副标题、角标或 CTA。'
      : `主标题：“${copy.headline}”\n副标题：“${copy.subtitle}”${['oz-specs', 'oz-rich-specs'].includes(active.id) && russianDimensions ? `\n规格行：“${russianDimensions}”` : ''}\n必须逐字绘制以上俄语原文，不得翻译、改写、增删、遗漏或另加文案。`;
    const singleFocusRule = active.id === 'oz-main'
      ? '本页不表达营销卖点，只让用户清晰识别商品本体。'
      : `本页唯一要表达的卖点以俄语主标题“${copy.headline}”为准。商品姿态、局部特写、图形和排版都只能服务这一件事；其他已确认事实只作背景核验，不得被做成第二、第三个卖点。`;
    const dimensionsSection = confirmedDimensions
      ? `【用户手动确认的尺寸（优先级最高）】\n${confirmedDimensions}\n这些是用户确认的唯一尺寸字段。在规格页，必须把已填写字段逐字绘制为俄语“${russianDimensions}”；未填写的尺寸不得推测、补齐或展示。在其他页面只可作为商品比例核验，不得额外展示或改写。\n\n`
      : '【用户手动确认的尺寸】\n未提供。不得在画面或俄语文案中生成任何长度、宽度、高度、尺寸数字或单位。\n\n';
    return `【任务】\n使用灵客 IMG-2 生成一张${ratio} Ozon ${mode === 'main' ? '商品卡片图' : 'Rich Content 详情图'}。本页的自然语言角色是：“${modelRole}”。输出尺寸为 ${resolution}。\n\n【商品身份锁定】\n严格还原全部参考图中的${product}。保持包装结构、轮廓、Logo 位置、原包装文字、图案、颜色、材质质感、部件、配件、数量和比例一致。品牌/型号“${brandText}”不得翻译或改写。禁止改款、改色、重绘包装或增减配件。\n\n【套图分镜蓝图】\n${visualBlueprint}\n这是套图中的独立一屏，必须同时遵守上述镜头、构图、环境、光线、商品占比和防重复规则。\n\n${dimensionsSection}【已确认事实】\n${pointText}\n只有以上信息和参考图中直接可见的信息可以用于画面。任何尺寸、容量、重量、数量、单位、型号、材质、成分、兼容性和包装清单必须逐字准确；没有得到确认就不写、不画。\n\n【本页唯一表达重点】\n${singleFocusRule}\n\n【自动使用场景规划】\n${usageScene}\n如果用户提供了场景参考图，优先参考其真实环境、动作和光线；如果没有场景参考图，直接根据上述产品用途生成场景，不要因此改成白底图。\n\n【画面内容】\n${active.description}。${mainImageRule}采用“${style.label}”风格，${styleDirection}，商品始终是视觉中心。\n\n【必须精确绘制的俄语文案】\n${exactCopy}\nIMG-2 必须在本次生成中把文案直接绘制进成品图；禁止后台叠字模板。不得输出中文营销文字、乱码、伪字母、错拼、漏字或裁切文字。\n\n【禁止内容】\n禁止虚构材质、认证、功效、承重、防水、兼容性、配件、价格、折扣、排名、绝对化效果或售后承诺；禁止廉价促销 Banner、前后对比、伪买家秀、站外联系方式、水印。`;
  }
  return `【任务】\n使用灵客 IMG-2 生成一张${ratio}电商${mode === 'main' ? '主图' : '详情页图片'}，图片类型为“${active.title}”，输出尺寸为 ${resolution}。\n\n【产品身份锁定】\n严格还原全部上传参考图中的${product}，保持包装结构、产品轮廓、品牌 Logo 位置、可见文字、图案元素、配色方案、材质质感、部件和数量一致。品牌为“${brandText}”。不得重新设计包装，不得改变产品颜色，不得增加或删除配件。\n\n【套图分镜蓝图】\n${visualBlueprint}\n这是套图中的独立一屏，必须同时遵守上述镜头、构图、环境、光线、商品占比和防重复规则。\n\n【自动使用场景规划】\n${usageScene}\n如果用户提供了场景参考图，优先参考其真实环境；如果没有场景参考图，直接根据产品用途生成合理场景。\n\n【画面内容】\n${active.description}。围绕以下经确认信息进行视觉表达：${pointText}。采用“${style.label}”风格，${style.description}；从产品图提取统一配色，主色约 60%、辅助色约 30%、点缀色约 10%，保留充足呼吸感和清晰信息层级。\n\n【必须生成的中文文字】\n主标题：“${copy.headline}”\n副标题：“${copy.subtitle}”\n必须逐字生成以上中文，不得改写、增删、翻译，不得出现错别字、乱码或无关文字。主标题醒目，副标题清晰，统一使用现代方正中文字体效果，像精品杂志一样排版。\n\n【负面要求】\n产品变形、包装重绘、Logo 变形、颜色漂移、材质错误、部件增减、数量错误、中文错字、乱码、漏字、擅自新增文案、文字重叠、文字遮挡产品、廉价促销感、画面杂乱、主体过小、低清晰度、水印。`;
}

export function SetCreatorWorkbench({ mode }: SetCreatorWorkbenchProps) {
  const [platform, setPlatform] = React.useState<SetMarketplace>('pinduoduo');
  const outputs = outputsFor(mode, platform);
  const [files, setFiles] = React.useState<ReferenceFile[]>([]);
  const [factAllowances, setFactAllowances] = React.useState<Record<string, boolean>>({});
  const [selectedIds, setSelectedIds] = React.useState(
    () => new Set(outputs.map((item) => item.id))
  );
  const [activeId, setActiveId] = React.useState(outputs[0].id);
  const [styleId, setStyleId] = React.useState<(typeof STYLES)[number]['id']>('editorial');
  const [category, setCategory] = React.useState('家居日用');
  const [productName, setProductName] = React.useState('');
  const [brand, setBrand] = React.useState('');
  const [sellingPoints, setSellingPoints] = React.useState('');
  const [dimensionLength, setDimensionLength] = React.useState('');
  const [dimensionWidth, setDimensionWidth] = React.useState('');
  const [dimensionHeight, setDimensionHeight] = React.useState('');
  const [dimensionUnit, setDimensionUnit] = React.useState<DimensionUnit>('cm');
  const [resolution, setResolution] = React.useState<SetOutputResolution>('2K');
  const [aspectRatio, setAspectRatio] = React.useState<SetAspectRatio>(
    mode === 'main' ? '1:1' : '2:3'
  );
  const [copyOverrides, setCopyOverrides] = React.useState<Record<string, CopyOverride>>({});
  const [notice, setNotice] = React.useState<string | null>(null);
  const [apiKey, setApiKey] = React.useState('');
  const [mimoApiKey, setMimoApiKey] = React.useState('');
  const [ozonProductRecognitionDeepThinking, setOzonProductRecognitionDeepThinking] = React.useState(false);
  const [ozonRussianCopyDeepThinking, setOzonRussianCopyDeepThinking] = React.useState(false);
  const [styleRecommendation, setStyleRecommendation] = React.useState<{
    id: string;
    reason: string;
  } | null>(null);
  const [phase, setPhase] = React.useState<
    'idle' | 'analyzing' | 'ready' | 'creating' | 'running' | 'done' | 'error'
  >('idle');
  const [analysis, setAnalysis] = React.useState<SetAnalysisResult | null>(null);
  const [job, setJob] = React.useState<SetJobSnapshot | null>(null);
  const [retryingId, setRetryingId] = React.useState<string | null>(null);
  const [generateConfirmationOpen, setGenerateConfirmationOpen] = React.useState(false);
  const [russianReviewOpen, setRussianReviewOpen] = React.useState(false);
  const [promptReviewOutput, setPromptReviewOutput] = React.useState<{
    title: string;
    prompt: string;
  } | null>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const objectUrlsRef = React.useRef<string[]>([]);

  React.useEffect(() => {
    return () => {
      for (const url of objectUrlsRef.current) URL.revokeObjectURL(url);
    };
  }, []);

  React.useEffect(() => {
    const syncApiCredentials = () => {
      const credentials = readApiCredentials();
      setApiKey(credentials.lingkeApiKey);
      setMimoApiKey(credentials.mimoApiKey);
    };
    syncApiCredentials();
    window.addEventListener('focus', syncApiCredentials);
    return () => window.removeEventListener('focus', syncApiCredentials);
  }, []);

  const activeOutput = outputs.find((item) => item.id === activeId) ?? outputs[0];
  const availableStyles = STYLES.filter(
    (style) => !style.marketplaces || style.marketplaces.includes(platform)
  );
  const activeStyle = availableStyles.find((item) => item.id === styleId) ?? availableStyles[0];
  const factLedger = React.useMemo<FactLedgerItem[]>(() => {
    const facts: FactLedgerItem[] = [];
    const add = (id: string, label: string, value: string, source: FactSource, evidence: string) => {
      if (value.trim()) facts.push({ id, label, value: value.trim(), source, evidence });
    };
    add('product-name', '产品名称', productName, 'manual', '用户输入');
    add('brand', '品牌', brand, 'manual', '用户输入');
    const dimensions = confirmedDimensionText(dimensionLength, dimensionWidth, dimensionHeight, dimensionUnit);
    if (dimensions) add('dimensions', '尺寸', dimensions, 'manual', '用户填写');
    sellingPoints.split(/\n|；|;/).forEach((value, index) =>
      add(`candidate-selling-${index}`, '候选卖点', value, 'candidate', '用户补充，等待 MiMo 按图片/包装核验')
    );
    analysis?.sellingPoints.forEach((value, index) =>
      add(`image-selling-${index}`, '已确认卖点', value, 'image', analysis.evidence[index] ?? 'MiMo 从参考图直接识别并核验')
    );
    return facts;
  }, [analysis, brand, dimensionHeight, dimensionLength, dimensionUnit, dimensionWidth, productName, sellingPoints]);
  const allowedFacts = factLedger.filter(
    (fact) => fact.source === 'candidate'
      ? factAllowances[fact.id] === true
      : factAllowances[fact.id] !== false
  );
  const allowedFactValue = (id: string, fallback = '') =>
    allowedFacts.find((fact) => fact.id === id)?.value ?? fallback;
  const allowedSellingPoints = allowedFacts
    .filter((fact) => fact.label.includes('卖点'))
    .map((fact) => fact.value)
    .filter((value, index, values) => values.indexOf(value) === index)
    .join('\n');
  const hasConfirmedDimensions = allowedFacts.some((fact) => fact.id === 'dimensions');
  const referenceMeta: SetReferenceMeta[] = files.map((item) => ({
    filename: item.file.name,
    purpose: item.purpose,
  }));
  const referenceIndicesForOutput = (outputId: string) => {
    const plan = OZON_SHOT_PLANS[outputId];
    if (!plan) return [];
    const indices: number[] = [];
    for (const purpose of plan.preferredPurposes) {
      files.forEach((item, index) => {
        if (item.purpose === purpose && !indices.includes(index + 1)) indices.push(index + 1);
      });
    }
    if (!indices.length && files.length) indices.push(1);
    return indices.slice(0, 5);
  };
  const cameraRecordForOutput = (outputId: string) => {
    const plan = OZON_SHOT_PLANS[outputId];
    if (!plan) return {};
    return {
      page_id: outputId,
      view: plan.view,
      shot_size: plan.shotSize,
      lens: plan.lens,
      scene: plan.scene,
      action: plan.action,
      product_ratio: plan.productRatio,
      failure_conditions: plan.failureConditions,
      reference_indices: referenceIndicesForOutput(outputId),
    };
  };
  const hasReferencePurpose = (purpose: SetReferencePurpose) =>
    files.some((item) => item.purpose === purpose);
  const pageBlockedReason = (outputId: string) => {
    if ((outputId === 'specification' || outputId === 'oz-specs' || outputId === 'oz-rich-specs') && !hasConfirmedDimensions) {
      return '缺少已确认的尺寸/参数证据';
    }
    if (outputId === 'oz-rich-package' && !hasReferencePurpose('package') && !hasReferencePurpose('accessory')) {
      return '缺少包装或配件参考图';
    }
    return null;
  };
  const eligibleSelectedOutputs = outputs.filter(
    (item) => selectedIds.has(item.id) && !pageBlockedReason(item.id)
  );
  const activeCopy = copyOverrides[activeOutput.id] ?? (
    platform === 'ozon'
      ? { headline: '', subtitle: '' }
      : {
          headline: activeOutput.defaultHeadline,
          subtitle: activeOutput.defaultSubtitle,
        }
  );
  const prompt = buildPrompt(
    mode,
    platform,
    aspectRatio,
    activeOutput,
    activeStyle,
    activeCopy,
    productName,
    brand,
    category,
    allowedSellingPoints,
    confirmedDimensionText(dimensionLength, dimensionWidth, dimensionHeight, dimensionUnit) ?? '',
    resolution
  );

  function addFiles(incoming: FileList | File[]) {
    const images = Array.from(incoming).filter((file) => file.type.startsWith('image/'));
    if (!images.length) return;
    setFiles((current) => {
      const existing = new Set(current.map((item) => `${item.file.name}:${item.file.size}`));
      const additions = images
        .filter((file) => !existing.has(`${file.name}:${file.size}`))
        .slice(0, Math.max(0, 12 - current.length))
        .map((file, additionIndex) => {
          const url = URL.createObjectURL(file);
          objectUrlsRef.current.push(url);
          return {
            file,
            url,
            purpose: (current.length === 0 && additionIndex === 0 ? 'anchor' : 'overall') as SetReferencePurpose,
          };
        });
      return [...current, ...additions];
    });
    setAnalysis(null);
    setStyleRecommendation(null);
    setPhase('idle');
    setNotice(null);
  }

  function removeFile(index: number) {
    setFiles((current) => {
      URL.revokeObjectURL(current[index].url);
      return current.filter((_, itemIndex) => itemIndex !== index);
    });
    setAnalysis(null);
    setStyleRecommendation(null);
    setPhase('idle');
  }

  function updateReferencePurpose(index: number, purpose: SetReferencePurpose) {
    setFiles((current) => current.map((item, itemIndex) => (
      itemIndex === index ? { ...item, purpose } : item
    )));
    setAnalysis(null);
    setPhase('idle');
  }

  function toggleOutput(id: string) {
    if (platform === 'ozon' && mode === 'main' && id === 'oz-main') return;
    if (pageBlockedReason(id)) {
      setNotice(`“${outputs.find((item) => item.id === id)?.title ?? id}”暂不可选：${pageBlockedReason(id)}。`);
      return;
    }
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id) && next.size > 1) next.delete(id);
      else next.add(id);
      return next;
    });
    setAnalysis(null);
    setPhase('idle');
  }

  function updateCopy(field: keyof CopyOverride, value: string) {
    setCopyOverrides((current) => ({
      ...current,
      [activeOutput.id]: { ...activeCopy, [field]: value },
    }));
  }

  function changePlatform(nextPlatform: SetMarketplace) {
    if (nextPlatform === platform) return;
    const nextOutputs = outputsFor(mode, nextPlatform);
    setPlatform(nextPlatform);
    setStyleId(nextPlatform === 'ozon' ? 'ozon-neutral-catalog' : 'editorial');
    setSelectedIds(new Set(nextOutputs.map((item) => item.id)));
    setActiveId(nextOutputs[0].id);
    setCopyOverrides({});
    setAnalysis(null);
    setStyleRecommendation(null);
    setJob(null);
    setRussianReviewOpen(false);
    setPhase('idle');
    setNotice(
      nextPlatform === 'ozon'
        ? '已切换到 Ozon：MiMo 会先生成可审核俄语文案，IMG-2 再逐字绘制进成品图。'
        : '已切换到拼多多：继续使用中文文案确认流程。'
    );
  }

  async function handleAnalyze() {
    const dimensions = confirmedDimensionText(
      dimensionLength,
      dimensionWidth,
      dimensionHeight,
      dimensionUnit
    );
    if (dimensions === null) {
      setNotice('手动尺寸可只填写已确认的长、宽或高；已填写的值需为大于 0 的数字。');
      return;
    }
    if (!files.length) {
      setNotice('请先上传至少一张产品图片。');
      inputRef.current?.click();
      return;
    }
    if (!mimoApiKey.trim()) {
      setNotice('请先在设置中填写小米 MiMo API Key。');
      return;
    }
    if (phase === 'analyzing' || phase === 'creating' || phase === 'running') return;
    setNotice(null);
    setJob(null);
    setRussianReviewOpen(false);
    setPhase('analyzing');
    try {
      const selectedOutputs = eligibleSelectedOutputs;
      if (!selectedOutputs.length) {
        setNotice('当前选中的页面都缺少所需证据。请补充尺寸、包装或场景参考图，或改选其他页面。');
        setPhase('idle');
        return;
      }
      const analysis = await analyzeProductImages(
        files.map((item) => item.file),
        mimoApiKey.trim(),
        `用户确认信息：产品名称=${productName || '未填写'}；品牌=${brand || '未填写'}；品类=${category || '未填写'}；手动确认尺寸=${dimensions || '未填写，禁止推测尺寸'}。\n用户补充候选卖点（仅供 MiMo 逐条核验，不是已确认事实；无法由图片或包装直接支持的候选必须标记未确认并排除）：${sellingPoints || '无'}`,
        selectedOutputs.map((item) => ({
          id: item.id,
          title: item.title,
          description: item.description,
        })),
        platform,
        platform === 'ozon' && ozonProductRecognitionDeepThinking,
        platform === 'ozon' && ozonRussianCopyDeepThinking,
        platform === 'ozon'
          ? availableStyles.map((style): SetStyleOption => ({
              id: style.id,
              label: style.label,
              description: style.description,
              direction: style.ozonDirection ?? style.description,
            }))
          : []
      );
      if (!productName.trim() && analysis.productName) setProductName(analysis.productName);
      if (!brand.trim() && analysis.brand) setBrand(analysis.brand);
      if (analysis.referenceViews.length) {
        const purposeByView: Partial<Record<string, SetReferencePurpose>> = {
          front: 'front', back: 'back', side: 'side', detail: 'material',
          package: 'package', scene: 'scene', top: 'overall', bottom: 'overall',
        };
        setFiles((current) => current.map((item, index) => {
          const recognized = analysis.referenceViews.find((view) => view.index === index + 1);
          const purpose = recognized && recognized.confidence >= 60
            ? purposeByView[recognized.view]
            : undefined;
          return purpose ? { ...item, purpose } : item;
        }));
      }
      const matchedCategory = PRODUCT_CATEGORIES.find(
        (item) => analysis.category.includes(item) || item.includes(analysis.category)
      );
      if (matchedCategory) {
        setCategory(matchedCategory);
      } else if (analysis.category.trim()) {
        setCategory(analysis.category.trim());
      }

      setCopyOverrides((current) => {
        const next = { ...current };
        for (const output of selectedOutputs) {
          const suggestion = analysis.copySuggestions[output.id];
          if (suggestion) next[output.id] = suggestion;
        }
        return next;
      });
      setAnalysis(analysis);
      if (platform === 'ozon' && analysis.recommendedStyleId) {
        const recommendedStyle = availableStyles.find(
          (style) => style.id === analysis.recommendedStyleId
        );
        if (recommendedStyle) {
          setStyleId(recommendedStyle.id);
          setStyleRecommendation({
            id: recommendedStyle.id,
            reason: analysis.recommendedStyleReason,
          });
        }
      }
      setPhase('ready');
      if (platform === 'ozon') {
        const firstRussianOutput = selectedOutputs.find((item) => item.id !== 'oz-main');
        if (firstRussianOutput) setActiveId(firstRussianOutput.id);
        setRussianReviewOpen(true);
      }
      setNotice(
        platform === 'ozon'
          ? 'MiMo 已根据确认事实生成俄语文案。请逐张审核或修改右侧俄语，IMG-2 会逐字绘制你确认的内容。'
          : 'MiMo 已根据图片证据生成每一屏文案。请逐屏检查右侧主标题和副标题，再开始生成。'
      );
    } catch (error) {
      setPhase('error');
      setNotice(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleGenerate(confirmed = false) {
    const dimensions = confirmedDimensionText(
      dimensionLength,
      dimensionWidth,
      dimensionHeight,
      dimensionUnit
    );
    if (dimensions === null) {
      setNotice('手动尺寸可只填写已确认的长、宽或高；已填写的值需为大于 0 的数字。');
      return;
    }
    if (!analysis) {
      await handleAnalyze();
      return;
    }
    if (phase === 'creating' || phase === 'running') return;
    if (platform === 'ozon') {
      const missingCopy = outputs.find(
        (item) =>
          selectedIds.has(item.id) &&
          item.id !== 'oz-main' &&
          (!copyOverrides[item.id]?.headline.trim() || !copyOverrides[item.id]?.subtitle.trim())
      );
      if (missingCopy) {
        setActiveId(missingCopy.id);
        setNotice(`请先确认“${missingCopy.title}”的俄语主标题和副标题。`);
        return;
      }
      const invalidCopy = outputs.find(
        (item) => selectedIds.has(item.id) && item.id !== 'oz-main' && ozonCopyProblem(copyOverrides[item.id])
      );
      if (invalidCopy) {
        setActiveId(invalidCopy.id);
        setNotice(`“${invalidCopy.title}”的${ozonCopyProblem(copyOverrides[invalidCopy.id])}，请在俄语确认框修正后再生成。`);
        setRussianReviewOpen(true);
        return;
      }
    }
    if (!confirmed) {
      setGenerateConfirmationOpen(true);
      return;
    }
    if (!apiKey.trim()) {
      setGenerateConfirmationOpen(false);
      setNotice('灵客 API Key 未配置：可以继续审核 MiMo 文案，配置后才能启动 IMG-2 生图。');
      return;
    }
    if (!mimoApiKey.trim()) {
      setGenerateConfirmationOpen(false);
      setNotice('小米 MiMo API Key 未配置：配置后才能启动 IMG-2 生图与质检。');
      return;
    }
    setGenerateConfirmationOpen(false);
    setNotice(null);
    setJob(null);
    setPhase('creating');
    try {
    const effectiveProductName = allowedFactValue(
        'product-name',
        productName.trim() || analysis.productName
      );
      const effectiveBrand = allowedFactValue('brand', brand.trim() || analysis.brand);
      const effectiveSellingPoints = allowedSellingPoints || analysis.sellingPoints.join('\n');
      const selectedOutputs = eligibleSelectedOutputs;
      if (!selectedOutputs.length) {
        setGenerateConfirmationOpen(false);
        setNotice('当前没有满足证据要求的页面可生成。');
        return;
      }
      const created = await createSetJob({
        files: files.map((item) => item.file),
        apiKey: apiKey.trim(),
        mimoApiKey: mimoApiKey.trim(),
        mode,
        platform,
        resolution,
        referenceMeta,
        outputs: selectedOutputs.map((item) => ({
          id: item.id,
          title: item.title,
          aspect_ratio: aspectRatio,
          headline: item.id === 'oz-main' ? '' : (
            copyOverrides[item.id]?.headline ?? item.defaultHeadline
          ),
          subtitle: item.id === 'oz-main' ? '' : (
            copyOverrides[item.id]?.subtitle ?? item.defaultSubtitle
          ),
          reference_indices: referenceIndicesForOutput(item.id),
          camera_record: cameraRecordForOutput(item.id),
          prompt: buildPrompt(
            mode,
            platform,
            aspectRatio,
            item,
            activeStyle,
            copyOverrides[item.id] ?? {
              headline: item.defaultHeadline,
              subtitle: item.defaultSubtitle,
            },
            effectiveProductName,
            effectiveBrand,
            category,
            effectiveSellingPoints,
            dimensions,
            resolution
          ),
        })),
      });
      setJob(created);
      setPhase('running');
      let current = created;
      while (
        current.status === 'queued' ||
        current.status === 'running' ||
        current.status === 'paused'
      ) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        current = await fetchSetJob(created.job_id);
        setJob(current);
      }
      if (current.status === 'failed') {
        throw new Error(current.error ?? '整套图片生成失败');
      }
      setPhase('done');
      setNotice(
        current.status === 'partial'
          ? '套图已部分完成，失败的页面可以单独重试。'
          : `套图生成完成，共 ${current.outputs.length} 张。`
      );
    } catch (error) {
      setPhase('error');
      setNotice(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleRetry(outputId: string) {
    if (!job || retryingId) return;
    setRetryingId(outputId);
    setNotice(null);
    try {
      let current = await retrySetOutput({
        jobId: job.job_id,
        outputId,
        apiKey: apiKey.trim(),
        mimoApiKey: mimoApiKey.trim(),
      });
      setJob(current);
      while (
        current.status === 'queued' ||
        current.status === 'running' ||
        current.status === 'paused'
      ) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        current = await fetchSetJob(job.job_id);
        setJob(current);
      }
      setNotice('该图已重试完成，可查看 MiMo 质检结果。');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setRetryingId(null);
    }
  }

  return (
    <div className="grid h-screen grid-cols-[240px_1fr] grid-rows-[64px_1fr] bg-ink-base">
      <div className="row-span-2">
        <Sidebar />
      </div>
      <div className="col-start-2">
        <Topbar />
      </div>
      <main className="col-start-2 row-start-2 overflow-auto">
        <div className="mx-auto max-w-[1500px] px-s-6 py-s-6">
          <header className="mb-s-6 flex flex-col justify-between gap-s-4 xl:flex-row xl:items-end">
            <div>
              <div className="mb-s-3 flex flex-wrap items-center gap-s-2">
                <Badge>新工作流</Badge>
                <Badge variant="secondary">MiMo 识别</Badge>
                <Badge variant="secondary">灵客 IMG-2 图文一体生成</Badge>
              </div>
              <h1 className="font-display text-4xl text-ink-primary">
                {mode === 'main' ? '主图套图' : '详情页套图'}
              </h1>
              <p className="mt-s-2 max-w-3xl text-sm leading-6 text-ink-muted">
                {platform === 'ozon'
                  ? `上传多个角度，由 MiMo 基于确认事实生成可审核俄语，再让 IMG-2 逐字绘制到${mode === 'main' ? ' Ozon 商品卡片套图' : ' Ozon Rich Content 详情图'}。`
                  : `上传多个角度，先确认商品身份与卖点，再按分类批量生成统一风格、完整带中文文字的${mode === 'main' ? '主图套图' : '详情页图片'}。`}
              </p>
            </div>
            <div className="space-y-s-2">
              <div className="flex justify-end gap-s-2" aria-label="选择目标平台">
                {([
                  ['pinduoduo', '拼多多 · 中文'],
                  ['ozon', 'Ozon · 俄语'],
                ] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => changePlatform(id)}
                    className={cn(
                      'rounded-pill border px-s-4 py-s-2 text-xs font-medium transition',
                      platform === id
                        ? 'border-accent bg-accent-wash text-accent'
                        : 'border-border-subtle bg-surface-01 text-ink-muted hover:text-ink-primary'
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-s-2 rounded-card border border-border-subtle bg-surface-01 px-s-4 py-s-3">
                {['上传素材', '产品识别', '套图方案', '批量生成'].map((step, index) => (
                  <React.Fragment key={step}>
                    <div className="flex items-center gap-s-2">
                      <span
                        className={cn(
                          'grid h-6 w-6 place-items-center rounded-full text-xs font-semibold',
                          index === 0 ? 'bg-accent text-ink-base-l' : 'bg-surface-03 text-ink-muted'
                        )}
                      >
                        {index + 1}
                      </span>
                      <span
                        className={cn(
                          'hidden text-xs md:inline',
                          index === 0 ? 'text-ink-primary' : 'text-ink-muted'
                        )}
                      >
                        {step}
                      </span>
                    </div>
                    {index < 3 ? <ChevronRight className="h-3.5 w-3.5 text-ink-faint" /> : null}
                  </React.Fragment>
                ))}
              </div>
            </div>
          </header>

          <div className="grid gap-s-5 xl:grid-cols-[minmax(0,1fr)_420px]">
            <div className="space-y-s-5">
              <Card className="overflow-hidden">
                <div className="flex items-center justify-between border-b border-border-subtle p-s-5">
                  <div className="flex items-center gap-s-3">
                    <span className="grid h-10 w-10 place-items-center rounded-std bg-accent-wash text-accent">
                      <UploadCloud className="h-5 w-5" />
                    </span>
                    <div>
                      <h2 className="font-medium text-ink-primary">1. 上传多角度产品图</h2>
                      <p className="mt-1 text-xs text-ink-muted">
                        建议上传正面、侧面、背面、俯拍和细节图，最多12张
                      </p>
                    </div>
                  </div>
                  <span className="text-xs text-ink-muted">{files.length}/12</span>
                </div>
                <div className="p-s-5">
                  <input
                    ref={inputRef}
                    className="hidden"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    multiple
                    onChange={(event) => event.target.files && addFiles(event.target.files)}
                  />
                  {files.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => inputRef.current?.click()}
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={(event) => {
                        event.preventDefault();
                        addFiles(event.dataTransfer.files);
                      }}
                      className="group flex min-h-56 w-full flex-col items-center justify-center rounded-card border border-dashed border-border-strong bg-ink-base/50 p-s-6 text-center transition hover:border-accent/60 hover:bg-accent-wash"
                    >
                      <span className="grid h-14 w-14 place-items-center rounded-full bg-surface-02 text-ink-secondary transition group-hover:text-accent">
                        <ImagePlus className="h-6 w-6" />
                      </span>
                      <span className="mt-s-4 font-medium text-ink-primary">
                        点击或拖入多张产品图
                      </span>
                      <span className="mt-s-2 text-xs text-ink-muted">
                        JPG、PNG、WebP · 单张不超过10MB
                      </span>
                    </button>
                  ) : (
                    <div className="grid grid-cols-3 gap-s-3 sm:grid-cols-4 lg:grid-cols-6">
                      {files.map((item, index) => (
                        <div
                          key={`${item.file.name}-${item.file.size}`}
                          className="group relative aspect-square overflow-hidden rounded-std border border-border-subtle bg-surface-02"
                        >
                          <img
                            src={item.url}
                            alt={`产品素材 ${index + 1}`}
                            className="h-full w-full object-cover"
                          />
                          <select
                            value={item.purpose}
                            onChange={(event) => updateReferencePurpose(index, event.target.value as SetReferencePurpose)}
                            className="absolute bottom-1.5 right-1.5 max-w-[72%] rounded-pill border border-white/30 bg-black/70 px-1.5 py-0.5 text-[10px] text-white outline-none"
                            aria-label={`素材 ${index + 1} 的用途`}
                          >
                            {REFERENCE_PURPOSES.map((purpose) => (
                              <option key={purpose.id} value={purpose.id} className="text-black">
                                {purpose.label}
                              </option>
                            ))}
                          </select>
                          <span className="absolute bottom-1.5 left-1.5 rounded-pill bg-black/65 px-2 py-0.5 text-[10px] text-white">
                            素材 {index + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeFile(index)}
                            className="absolute right-1.5 top-1.5 grid h-6 w-6 place-items-center rounded-full bg-black/70 text-white opacity-0 transition group-hover:opacity-100"
                            aria-label={`移除素材 ${index + 1}`}
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                      {files.length < 12 ? (
                        <button
                          type="button"
                          onClick={() => inputRef.current?.click()}
                          className="grid aspect-square place-items-center rounded-std border border-dashed border-border-strong bg-surface-02 text-ink-muted transition hover:border-accent/60 hover:text-accent"
                        >
                          <Plus className="h-5 w-5" />
                          <span className="sr-only">继续添加</span>
                        </button>
                      ) : null}
                    </div>
                  )}
                </div>
              </Card>

              <Card>
                <div className="flex items-center gap-s-3 border-b border-border-subtle p-s-5">
                  <span className="grid h-10 w-10 place-items-center rounded-std bg-accent-wash text-accent">
                    <Box className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="font-medium text-ink-primary">5. 选择图片比例</h2>
                    <p className="mt-1 text-xs text-ink-muted">
                      主图和详情页都支持四种比例；生成、质检与单张重试会沿用当前选择
                    </p>
                  </div>
                </div>
                <div className="grid gap-s-3 p-s-5 sm:grid-cols-2 lg:grid-cols-4">
                  {ASPECT_RATIOS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => setAspectRatio(option.id)}
                      className={cn(
                        'rounded-card border p-s-4 text-left transition',
                        aspectRatio === option.id
                          ? 'border-accent bg-accent-wash'
                          : 'border-border-subtle bg-surface-02 hover:border-border-strong'
                      )}
                    >
                      <span className="block text-sm font-medium text-ink-primary">{option.label}</span>
                      <span className="mt-s-2 block text-xs leading-5 text-ink-muted">
                        {option.description}
                      </span>
                    </button>
                  ))}
                </div>
              </Card>

              <Card>
                <div className="flex items-center gap-s-3 border-b border-border-subtle p-s-5">
                  <span className="grid h-10 w-10 place-items-center rounded-std bg-accent-wash text-accent">
                    <PackageCheck className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="font-medium text-ink-primary">2. 产品信息与卖点</h2>
                    <p className="mt-1 text-xs text-ink-muted">
                      MiMo 将以图片证据为准识别；你也可以提前补充已确认信息
                    </p>
                  </div>
                </div>
                <div className="grid gap-s-4 p-s-5 md:grid-cols-2">
                  <label className="space-y-s-2 text-xs text-ink-muted">
                    产品名称
                    <input
                      value={productName}
                      onChange={(event) => setProductName(event.target.value)}
                      placeholder="例如：便携式榨汁杯"
                      className="w-full rounded-input border border-border-subtle bg-surface-02 px-s-3 py-s-3 text-sm text-ink-primary outline-none focus:border-accent/60"
                    />
                  </label>
                  <label className="space-y-s-2 text-xs text-ink-muted">
                    品牌名称
                    <input
                      value={brand}
                      onChange={(event) => setBrand(event.target.value)}
                      placeholder="不确定可以留空，由 MiMo 识别"
                      className="w-full rounded-input border border-border-subtle bg-surface-02 px-s-3 py-s-3 text-sm text-ink-primary outline-none focus:border-accent/60"
                    />
                  </label>
                  <div className="space-y-s-2 text-xs text-ink-muted md:col-span-2">
                    商品品类
                    <div className="space-y-s-3">
                      {PRODUCT_CATEGORY_GROUPS.map((group) => (
                        <div key={group.label} className="flex flex-wrap items-center gap-s-2">
                          <span className="w-16 shrink-0 text-[11px] text-ink-faint">{group.label}</span>
                          {group.items.map((item) => (
                            <button
                              key={item}
                              type="button"
                              onClick={() => setCategory(item)}
                              className={cn(
                                'rounded-pill border px-s-3 py-s-2 text-xs transition',
                                category === item
                                  ? 'border-accent bg-accent-wash text-accent'
                                  : 'border-border-subtle bg-surface-02 text-ink-muted hover:text-ink-primary'
                              )}
                            >
                              {item}
                            </button>
                          ))}
                        </div>
                      ))}
                      <div className="flex flex-wrap items-center gap-s-2">
                        <span className="w-16 shrink-0 text-[11px] text-ink-faint">其他</span>
                        <button
                          type="button"
                          onClick={() => setCategory('')}
                          className={cn(
                            'rounded-pill border px-s-3 py-s-2 text-xs transition',
                            !category || !PRODUCT_CATEGORIES.includes(category as (typeof PRODUCT_CATEGORIES)[number])
                              ? 'border-accent bg-accent-wash text-accent'
                              : 'border-border-subtle bg-surface-02 text-ink-muted hover:text-ink-primary'
                          )}
                        >
                          自定义品类
                        </button>
                        {(!category || !PRODUCT_CATEGORIES.includes(category as (typeof PRODUCT_CATEGORIES)[number])) && (
                          <input
                            value={category}
                            onChange={(event) => setCategory(event.target.value)}
                            placeholder="例如：乐器配件、渔具、婚庆用品"
                            className="min-w-56 flex-1 rounded-input border border-border-subtle bg-surface-02 px-s-3 py-s-2 text-xs text-ink-primary outline-none focus:border-accent/60"
                          />
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="space-y-s-2 text-xs text-ink-muted md:col-span-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-s-3 gap-y-s-1">
                      <span>手动确认尺寸（可选，生成规格图时建议填写）</span>
                      <span className="text-[11px] text-ink-faint">
                        可只填写已确认字段；会直接带入 MiMo 与 IMG-2 提示词
                      </span>
                    </div>
                    <div className="grid gap-s-2 sm:grid-cols-4">
                      <label className="space-y-1">
                        <span className="sr-only">长度</span>
                        <input
                          inputMode="decimal"
                          value={dimensionLength}
                          onChange={(event) => setDimensionLength(event.target.value)}
                          placeholder="长"
                          className="w-full rounded-input border border-border-subtle bg-surface-02 px-s-3 py-s-3 text-sm text-ink-primary outline-none focus:border-accent/60"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="sr-only">宽度</span>
                        <input
                          inputMode="decimal"
                          value={dimensionWidth}
                          onChange={(event) => setDimensionWidth(event.target.value)}
                          placeholder="宽"
                          className="w-full rounded-input border border-border-subtle bg-surface-02 px-s-3 py-s-3 text-sm text-ink-primary outline-none focus:border-accent/60"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="sr-only">高度</span>
                        <input
                          inputMode="decimal"
                          value={dimensionHeight}
                          onChange={(event) => setDimensionHeight(event.target.value)}
                          placeholder="高"
                          className="w-full rounded-input border border-border-subtle bg-surface-02 px-s-3 py-s-3 text-sm text-ink-primary outline-none focus:border-accent/60"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="sr-only">尺寸单位</span>
                        <select
                          value={dimensionUnit}
                          onChange={(event) => setDimensionUnit(event.target.value as DimensionUnit)}
                          className="w-full rounded-input border border-border-subtle bg-surface-02 px-s-3 py-s-3 text-sm text-ink-primary outline-none focus:border-accent/60"
                        >
                          <option value="cm">厘米 cm</option>
                          <option value="mm">毫米 mm</option>
                        </select>
                      </label>
                    </div>
                    {confirmedDimensionText(dimensionLength, dimensionWidth, dimensionHeight, dimensionUnit) ? (
                      <p className="text-[11px] leading-5 text-accent">
                        将写入提示词：{confirmedDimensionText(dimensionLength, dimensionWidth, dimensionHeight, dimensionUnit)}
                      </p>
                    ) : null}
                  </div>
                  <label className="space-y-s-2 text-xs text-ink-muted md:col-span-2">
                    补充候选卖点（先由 MiMo 核验）
                    <textarea
                      value={sellingPoints}
                      onChange={(event) => setSellingPoints(event.target.value)}
                      placeholder="每行一个候选卖点；不填写时由 MiMo 从图片证据中提取"
                      rows={3}
                      className="w-full resize-none rounded-input border border-border-subtle bg-surface-02 px-s-3 py-s-3 text-sm leading-6 text-ink-primary outline-none focus:border-accent/60"
                    />
                  </label>
                  <div className="space-y-s-3 rounded-std border border-border-subtle bg-surface-02 p-s-4 md:col-span-2">
                    <div>
                      <p className="text-xs leading-5 text-ink-muted">只有已确认事实会进入 IMG-2 提示词；用户补充卖点会先由 MiMo 核验，未确认候选不会发送给灵客。</p>
                      <p className="text-sm font-medium text-ink-primary">事实台账</p>
                      <p className="mt-1 text-xs leading-5 text-ink-muted">
                        只有勾选的已确认事实会进入本次提示词；图片识别项来自 MiMo 对参考图的直接识别。
                      </p>
                    </div>
                    {factLedger.length ? (
                      <div className="space-y-2">
                        {factLedger.map((fact) => {
                          const isCandidate = fact.source === 'candidate';
                          const allowed = isCandidate
                            ? factAllowances[fact.id] === true
                            : factAllowances[fact.id] !== false;
                          return (
                            <label key={fact.id} className={`flex items-start gap-2 rounded-input border border-border-subtle px-3 py-2 text-xs ${isCandidate ? 'opacity-75' : ''}`}>
                              <input
                                type="checkbox"
                                checked={allowed}
                                disabled={isCandidate}
                                onChange={(event) => setFactAllowances((current) => ({
                                  ...current,
                                  [fact.id]: event.target.checked,
                                }))}
                                className="mt-0.5 accent-current"
                              />
                              <span className="min-w-0 flex-1">
                                <span className="font-medium text-ink-primary">{fact.label}：{fact.value}</span>
                                <span className="ml-2 text-ink-faint">
                                  {fact.source === 'manual'
                                    ? '用户确认'
                                    : fact.source === 'candidate'
                                      ? allowed ? '用户确认，已加入提示词' : '候选，默认不进入提示词'
                                      : '图片直接可见并经 MiMo 核验'} · {fact.evidence}
                                </span>
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-xs text-ink-faint">填写产品信息或完成 MiMo 识别后，这里会列出可用于生成的事实。</p>
                    )}
                  </div>
                  {platform === 'ozon' && (
                    <div className="space-y-s-3 rounded-std border border-border-subtle bg-surface-02 p-s-4 md:col-span-2">
                      <div className="flex items-center justify-between gap-s-4">
                        <div>
                          <p className="text-sm font-medium text-ink-primary">产品识别深度思考</p>
                          <p className="mt-1 text-xs leading-5 text-ink-muted">
                            识别商品、包装与可确认事实。默认关闭，日常识别更快；同一图片会自动复用最近的识别结果。
                          </p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={ozonProductRecognitionDeepThinking}
                          onClick={() => setOzonProductRecognitionDeepThinking((current) => !current)}
                          className={cn(
                            'relative h-6 w-11 shrink-0 rounded-full transition-colors',
                            ozonProductRecognitionDeepThinking ? 'bg-accent' : 'bg-surface-04'
                          )}
                        >
                          <span
                            className={cn(
                              'absolute top-1 h-4 w-4 rounded-full bg-white shadow-sm transition-transform',
                              ozonProductRecognitionDeepThinking ? 'translate-x-6' : 'translate-x-1'
                            )}
                          />
                          <span className="sr-only">切换产品识别深度思考</span>
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-s-4 border-t border-border-subtle pt-s-3">
                        <div>
                          <p className="text-sm font-medium text-ink-primary">俄语文案深度思考</p>
                          <p className="mt-1 text-xs leading-5 text-ink-muted">
                            仅用于俄语主副标题和中文释义；图片质检保持快速模式。深度回答未输出 JSON 时会自动快速回退一次。
                          </p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={ozonRussianCopyDeepThinking}
                          onClick={() => setOzonRussianCopyDeepThinking((current) => !current)}
                          className={cn(
                            'relative h-6 w-11 shrink-0 rounded-full transition-colors',
                            ozonRussianCopyDeepThinking ? 'bg-accent' : 'bg-surface-04'
                          )}
                        >
                          <span
                            className={cn(
                              'absolute top-1 h-4 w-4 rounded-full bg-white shadow-sm transition-transform',
                              ozonRussianCopyDeepThinking ? 'translate-x-6' : 'translate-x-1'
                            )}
                          />
                          <span className="sr-only">切换俄语文案深度思考</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </Card>

              <Card>
                <div className="flex flex-col justify-between gap-s-3 border-b border-border-subtle p-s-5 md:flex-row md:items-center">
                  <div className="flex items-center gap-s-3">
                    <span className="grid h-10 w-10 place-items-center rounded-std bg-accent-wash text-accent">
                      <Layers3 className="h-5 w-5" />
                    </span>
                    <div>
                      <h2 className="font-medium text-ink-primary">3. 选择套图分类</h2>
                      <p className="mt-1 text-xs text-ink-muted">
                        已选择 {selectedIds.size}/{outputs.length} 张，可单独关闭不需要的页面
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedIds(new Set(outputs.map((item) => item.id)))}
                    className="text-xs text-accent hover:text-accent-soft"
                  >
                    恢复全部
                  </button>
                </div>
                <div className="grid gap-s-3 p-s-5 sm:grid-cols-2 lg:grid-cols-4">
                  {outputs.map((item) => {
                    const selected = selectedIds.has(item.id);
                    const active = activeId === item.id;
                    const required = platform === 'ozon' && mode === 'main' && item.id === 'oz-main';
                    const blockedReason = pageBlockedReason(item.id);
                    return (
                      <div
                        key={item.id}
                        className={cn(
                          'relative overflow-hidden rounded-card border transition',
                          active
                            ? 'border-accent bg-accent-wash'
                            : 'border-border-subtle bg-surface-02 hover:border-border-strong'
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => setActiveId(item.id)}
                          className="h-full w-full p-s-4 text-left"
                        >
                          <span
                            className={cn(
                              'mb-s-4 block h-1.5 w-14 rounded-full bg-gradient-to-r',
                              item.accent
                            )}
                          />
                          <span className="block pr-7 text-sm font-medium text-ink-primary">
                            {item.title}
                          </span>
                          <span className="mt-s-2 block text-xs leading-5 text-ink-muted">
                            {item.description}
                          </span>
                          {blockedReason ? (
                            <span className="mt-s-2 block text-[10px] leading-4 text-warning">需补充证据：{blockedReason}</span>
                          ) : null}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleOutput(item.id)}
                          disabled={required || (!selected && Boolean(blockedReason))}
                          title={required ? 'Ozon 标准首图必须保留并排在第一张' : undefined}
                          aria-label={
                            required
                              ? `${item.title}为 Ozon 必选首图`
                              : `${selected ? '取消' : '选择'}${item.title}`
                          }
                          className={cn(
                            'absolute right-3 top-3 grid h-5 w-5 place-items-center rounded-full border transition',
                            selected
                              ? 'border-accent bg-accent text-white'
                              : 'border-border-strong bg-transparent text-transparent',
                            (required || (!selected && blockedReason)) && 'cursor-not-allowed ring-2 ring-accent/20'
                          )}
                        >
                          <Check className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </Card>

              <Card>
                <div className="flex items-center gap-s-3 border-b border-border-subtle p-s-5">
                  <span className="grid h-10 w-10 place-items-center rounded-std bg-accent-wash text-accent">
                    <Palette className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="font-medium text-ink-primary">4. 统一视觉风格</h2>
                    <p className="mt-1 text-xs text-ink-muted">
                      功能分类决定表达什么，视觉风格决定整套图片长什么样
                    </p>
                  </div>
                </div>
                {platform === 'ozon' && styleRecommendation && (
                  <div className="mx-s-5 mt-s-4 rounded-std border border-accent/30 bg-accent-wash px-s-4 py-s-3 text-xs leading-5 text-ink-secondary">
                    <span className="font-medium text-accent">MiMo 已推荐并应用：</span>
                    {availableStyles.find((style) => style.id === styleRecommendation.id)?.label}
                    {styleRecommendation.reason ? ` · ${styleRecommendation.reason}` : ''}
                    <span className="ml-s-2 text-ink-muted">可直接点击下方任意预设改用。</span>
                  </div>
                )}
                <div
                  className={cn(
                    'grid gap-s-3 p-s-5 sm:grid-cols-2',
                    platform === 'ozon' ? 'lg:grid-cols-3' : 'lg:grid-cols-5'
                  )}
                >
                  {availableStyles.map((style) => (
                    <button
                      key={style.id}
                      type="button"
                      onClick={() => setStyleId(style.id)}
                      className={cn(
                        'rounded-card border p-s-4 text-left transition',
                        styleId === style.id
                          ? 'border-accent bg-accent-wash'
                          : 'border-border-subtle bg-surface-02 hover:border-border-strong'
                      )}
                    >
                      <span className="flex items-center gap-s-2 text-sm font-medium text-ink-primary">
                        {style.label}
                        {style.marketplaces?.includes('ozon') && (
                          <span className="rounded-pill bg-accent/10 px-s-2 py-0.5 text-[10px] font-medium text-accent">
                            Ozon 专用
                          </span>
                        )}
                        {styleRecommendation?.id === style.id && (
                          <span className="rounded-pill bg-accent px-s-2 py-0.5 text-[10px] font-medium text-white">
                            MiMo 推荐
                          </span>
                        )}
                      </span>
                      <span className="mt-s-2 block text-xs leading-5 text-ink-muted">
                        {style.description}
                      </span>
                    </button>
                  ))}
                </div>
              </Card>

              <Card>
                <div className="flex items-center gap-s-3 border-b border-border-subtle p-s-5">
                  <span className="grid h-10 w-10 place-items-center rounded-std bg-accent-wash text-accent">
                    <Layers3 className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="font-medium text-ink-primary">6. 选择输出尺寸</h2>
                    <p className="mt-1 text-xs text-ink-muted">
                      尺寸与 {aspectRatio} 比例会一起直接传给 IMG-2
                    </p>
                  </div>
                </div>
                <div className="grid gap-s-3 p-s-5 sm:grid-cols-3">
                  {OUTPUT_RESOLUTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => setResolution(option.id)}
                      className={cn(
                        'rounded-card border p-s-4 text-left transition',
                        resolution === option.id
                          ? 'border-accent bg-accent-wash'
                          : 'border-border-subtle bg-surface-02 hover:border-border-strong'
                      )}
                    >
                      <span className="block text-sm font-medium text-ink-primary">{option.label}</span>
                      <span className="mt-s-2 block text-xs leading-5 text-ink-muted">
                        {option.description}
                      </span>
                    </button>
                  ))}
                </div>
              </Card>
            </div>

            <aside className="space-y-s-4 xl:sticky xl:top-s-5 xl:self-start">
              <Card className="overflow-hidden">
                <div className="border-b border-border-subtle bg-gradient-to-br from-accent-wash to-transparent p-s-5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-s-2">
                      <Sparkles className="h-4 w-4 text-accent" />
                      <h2 className="font-medium text-ink-primary">当前图片设计</h2>
                    </div>
                    <Badge variant="secondary">
                      {aspectRatio} · {resolution}
                    </Badge>
                  </div>
                  <p className="mt-s-2 text-xs text-ink-muted">
                    {activeOutput.title} · {activeStyle.label}
                  </p>
                </div>
                <div className="space-y-s-4 p-s-5">
                  <div
                    className={cn(
                      'relative overflow-hidden rounded-card bg-gradient-to-br p-s-5',
                      activeOutput.accent,
                      aspectRatioClass(aspectRatio, true)
                    )}
                  >
                    <div className="absolute inset-0 bg-black/35" />
                    <div className="relative flex h-full flex-col justify-between">
                      <div>
                        <p className="text-xl font-semibold text-white">
                          {platform === 'ozon'
                            ? activeOutput.id === 'oz-main'
                              ? '首图不新增营销文字'
                              : activeCopy.headline || '等待 MiMo 生成俄语标题'
                            : activeCopy.headline}
                        </p>
                        <p className="mt-2 max-w-[250px] text-xs leading-5 text-white/75">
                          {platform === 'ozon'
                            ? activeOutput.id === 'oz-main'
                              ? '只展示真实商品本体'
                              : activeCopy.subtitle || '分析后可在下方审核和修改'
                            : activeCopy.subtitle}
                        </p>
                      </div>
                      <div className="mx-auto grid h-28 w-28 place-items-center rounded-[32px] border border-white/30 bg-white/15 shadow-2xl backdrop-blur">
                        <Box className="h-12 w-12 text-white/80" />
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-white/70">
                        <span>{brand || '品牌视觉'}</span>
                        <span>IMG-2 图文一体生成</span>
                      </div>
                    </div>
                  </div>
                  {platform === 'ozon' && activeOutput.id === 'oz-main' ? (
                    <div className="rounded-std border border-accent/30 bg-accent-wash p-s-3 text-xs leading-5 text-ink-secondary">
                      Ozon 标准首图不新增营销标题或副标题，只展示真实商品。该图没有俄语文案编辑项。
                    </div>
                  ) : (
                    <>
                      {platform === 'ozon' ? (
                        <div className="rounded-std border border-accent/30 bg-accent-wash p-s-3 text-xs leading-5 text-ink-secondary">
                          这是 MiMo 基于确认事实生成的俄语文案。你可以审核修改；IMG-2 会逐字绘制最终内容，不会后台叠字。
                        </div>
                      ) : null}
                      <label className="block space-y-s-2 text-xs text-ink-muted">
                        {platform === 'ozon' ? '俄语主标题（IMG-2 逐字绘制）' : '主标题'}
                        <input
                          value={activeCopy.headline}
                          maxLength={platform === 'ozon' ? 80 : 18}
                          onChange={(event) => updateCopy('headline', event.target.value)}
                          className="w-full rounded-input border border-border-subtle bg-surface-02 px-s-3 py-s-2.5 text-sm text-ink-primary outline-none focus:border-accent/60"
                        />
                      </label>
                      <label className="block space-y-s-2 text-xs text-ink-muted">
                        {platform === 'ozon' ? '俄语副标题（IMG-2 逐字绘制）' : '副标题'}
                        <input
                          value={activeCopy.subtitle}
                          maxLength={platform === 'ozon' ? 160 : 28}
                          onChange={(event) => updateCopy('subtitle', event.target.value)}
                          className="w-full rounded-input border border-border-subtle bg-surface-02 px-s-3 py-s-2.5 text-sm text-ink-primary outline-none focus:border-accent/60"
                        />
                      </label>
                      {platform === 'ozon' && (activeCopy.headlineZh || activeCopy.subtitleZh) ? (
                        <div className="rounded-std border border-border-subtle bg-surface-02 p-s-3 text-xs leading-5 text-ink-secondary">
                          <p className="font-medium text-ink-primary">中文释义（仅供审核，不会绘制到图片）</p>
                          <p className="mt-1">{activeCopy.headlineZh || '—'}</p>
                          <p>{activeCopy.subtitleZh || '—'}</p>
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              </Card>

              <Card className="overflow-hidden">
                <div className="flex items-center justify-between border-b border-border-subtle p-s-4">
                  <div className="flex items-center gap-s-2">
                    <FileText className="h-4 w-4 text-accent" />
                    <h3 className="text-sm font-medium text-ink-primary">IMG-2 提示词预览</h3>
                  </div>
                  <span className="text-[10px] text-ink-faint">实时生成</span>
                </div>
                <pre className="max-h-56 overflow-auto whitespace-pre-wrap p-s-4 font-sans text-[11px] leading-5 text-ink-muted">
                  {prompt}
                </pre>
              </Card>

              <div className="rounded-card border border-border-subtle bg-surface-01 p-s-4">
                <div className="mb-s-3 flex items-center justify-between gap-s-3">
                  <div>
                    <p className="text-sm font-medium text-ink-primary">大模型 API</p>
                    <p className="mt-s-1 text-xs leading-5 text-ink-muted">
                      {apiKey.trim() && mimoApiKey.trim()
                        ? '已从设置读取灵客与小米 MiMo API Key。'
                        : '请先在设置中配置灵客与小米 MiMo API Key。'}
                    </p>
                  </div>
                  <Link href="/settings" className="shrink-0 text-xs text-accent hover:underline">
                    前往设置
                  </Link>
                </div>
                <div className="mb-s-3 flex items-center justify-between text-xs">
                  <span className="text-ink-muted">本次计划</span>
                  <span className="font-medium text-ink-primary">
                    {selectedIds.size} 张 · {platform === 'ozon' ? 'Ozon 俄语' : category} · {aspectRatio} · {resolution}
                  </span>
                </div>
                <Button
                  className="w-full"
                  size="lg"
                  disabled={phase === 'analyzing' || phase === 'creating' || phase === 'running'}
                  onClick={() => void (analysis ? handleGenerate() : handleAnalyze())}
                >
                  {phase === 'analyzing' || phase === 'creating' || phase === 'running' ? (
                    <LoaderCircle className="h-4 w-4 animate-spin" />
                  ) : (
                    <WandSparkles className="h-4 w-4" />
                  )}
                  {phase === 'analyzing'
                    ? platform === 'ozon' ? 'MiMo 正在生成俄语文案' : 'MiMo 正在识别并生成文案'
                    : phase === 'creating'
                      ? '正在创建套图任务'
                      : phase === 'running'
                        ? job?.status === 'paused'
                          ? `任务已暂停 ${job.progress}%`
                          : `IMG-2 生成中 ${job?.progress ?? 0}%`
                        : analysis
                          ? platform === 'ozon' ? '确认俄语并生成整套' : '确认文案并生成整套'
                          : platform === 'ozon' ? 'MiMo 识别并生成俄语文案' : 'MiMo 识别并生成文案'}
                </Button>
                {job ? (
                  <div className="mt-s-3">
                    <div className="h-1.5 overflow-hidden rounded-full bg-surface-03">
                      <div
                        className="h-full rounded-full bg-accent transition-all"
                        style={{ width: `${job.progress}%` }}
                      />
                    </div>
                    <div className="mt-s-3 grid grid-cols-2 gap-s-2">
                      {job.outputs.map((output) => {
                        const url = resolveSetOutputUrl(output.image_url);
                        const actualView = typeof output.camera_record?.actual_view === 'string'
                          ? output.camera_record.actual_view
                          : '';
                        const planMatch = typeof output.camera_record?.plan_match === 'number'
                          ? output.camera_record.plan_match
                          : null;
                        const shouldRetry =
                          output.status === 'failed' ||
                          output.qa_decision === 'review' ||
                          output.qa_decision === 'regenerate';
                        return (
                          <div
                            key={output.id}
                            className="overflow-hidden rounded-std border border-border-subtle bg-surface-02"
                          >
                            {url ? (
                              <a href={url} target="_blank" rel="noreferrer">
                                <img
                                  src={url}
                                  alt={output.title}
                                  className={cn(
                                    'w-full object-cover',
                                    aspectRatioClass(output.aspect_ratio)
                                  )}
                                />
                              </a>
                            ) : (
                              <div
                                className={cn(
                                  'grid place-items-center text-[10px] text-ink-muted',
                                  aspectRatioClass(output.aspect_ratio)
                                )}
                              >
                                {output.status === 'failed'
                                  ? '生成失败'
                                  : output.status === 'running'
                                    ? '正在生成'
                                    : '等待生成'}
                              </div>
                            )}
                            <div className="space-y-1.5 px-s-2 py-s-2">
                              <div className="flex items-center justify-between gap-1">
                                <p className="truncate text-[10px] text-ink-secondary">
                                  {output.title}
                                </p>
                                {output.qa_decision ? (
                                  <span
                                    className={cn(
                                      'shrink-0 rounded-pill px-1.5 py-0.5 text-[9px]',
                                      output.qa_decision === 'pass'
                                        ? 'bg-success/10 text-success'
                                        : 'bg-warning/10 text-warning'
                                    )}
                                  >
                                    {output.qa_decision === 'pass' ? '质检通过' : '需复核'}
                                  </span>
                                ) : null}
                              </div>
                              {output.product_consistency !== null ? (
                                <p className="text-[9px] leading-4 text-ink-faint">
                                  商品 {output.product_consistency} · 文字{' '}
                                  {output.text_accuracy ?? '--'} · 版式{' '}
                                  {output.style_consistency ?? '--'}
                                </p>
                              ) : null}
                              {actualView || output.reference_indices?.length ? (
                                <p className="text-[9px] leading-4 text-ink-faint">
                                  {actualView ? `实际镜头 ${actualView}` : '镜头待质检'}
                                  {planMatch !== null ? ` · 计划匹配 ${planMatch}` : ''}
                                  {output.reference_indices?.length
                                    ? ` · 参考图 ${output.reference_indices.join('/')}`
                                    : ''}
                                </p>
                              ) : null}
                              {output.qa_issues[0] ? (
                                <p className="line-clamp-2 text-[9px] leading-4 text-warning">
                                  {output.qa_issues[0]}
                                </p>
                              ) : null}
                              {output.error ? (
                                <p className="line-clamp-2 text-[9px] leading-4 text-danger">
                                  {output.error}
                                </p>
                              ) : null}
                              {output.failure_category ? (
                                <p className="text-[9px] leading-4 text-ink-faint">
                                  失败分类：{{
                                    api: '接口/网络',
                                    reference: '参考图证据',
                                    copy: '文案',
                                    consistency: '商品一致性',
                                    quality: '画面质量',
                                    unknown: '其他',
                                  }[output.failure_category]}
                                </p>
                              ) : null}
                              <button
                                type="button"
                                onClick={() =>
                                  setPromptReviewOutput({ title: output.title, prompt: output.prompt })
                                }
                                className="w-full rounded-input border border-border-subtle py-1.5 text-[10px] text-ink-secondary transition hover:border-accent/50 hover:text-accent"
                              >
                                查看实际提示词
                              </button>
                              {shouldRetry ? (
                                <button
                                  type="button"
                                  disabled={Boolean(retryingId)}
                                  onClick={() => void handleRetry(output.id)}
                                  className="flex w-full items-center justify-center gap-1 rounded-input border border-border-subtle py-1.5 text-[10px] text-accent transition hover:border-accent/50 disabled:opacity-50"
                                >
                                  <RotateCcw
                                    className={cn(
                                      'h-3 w-3',
                                      retryingId === output.id && 'animate-spin'
                                    )}
                                  />
                                  {retryingId === output.id ? '重试中' : '单张重试'}
                                </button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {resolveSetArchiveUrl(job.archive_url) ? (
                      <a
                        href={resolveSetArchiveUrl(job.archive_url) ?? undefined}
                        className="mt-s-3 flex h-9 w-full items-center justify-center gap-s-2 rounded-input border border-border-strong text-xs font-medium text-ink-primary transition hover:bg-surface-02"
                      >
                        <Download className="h-3.5 w-3.5" />
                        下载整套 ZIP（含质检报告）
                      </a>
                    ) : null}
                  </div>
                ) : null}
                {notice ? (
                  <div
                    className={cn(
                      'mt-s-3 flex gap-s-2 rounded-std border p-s-3 text-xs leading-5',
                      files.length
                        ? 'border-success/30 bg-success/10 text-success'
                        : 'border-warning/30 bg-warning/10 text-warning'
                    )}
                  >
                    {files.length ? (
                      <Check className="mt-0.5 h-4 w-4 shrink-0" />
                    ) : (
                      <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                    )}
                    <span>{notice}</span>
                  </div>
                ) : null}
                <div className="mt-s-3 flex items-center justify-center gap-s-2 text-[10px] text-ink-faint">
                  <LoaderCircle className="h-3 w-3" />
                  {platform === 'ozon'
                    ? 'MiMo 先写俄语 · IMG-2 逐字成图 · MiMo 再核对文字与商品'
                    : 'IMG-2 直接生成画面与中文，MiMo 自动检查商品和文字'}
                </div>
              </div>
            </aside>
          </div>
        </div>
      </main>
      <Dialog
        open={Boolean(promptReviewOutput)}
        onOpenChange={(open) => {
          if (!open) setPromptReviewOutput(null);
        }}
      >
        <DialogContent className="w-[calc(100vw-2rem)] max-w-4xl p-s-5">
          <DialogHeader className="pr-s-8 text-left">
            <DialogTitle>{promptReviewOutput?.title ?? '图片'}的实际提示词</DialogTitle>
            <DialogDescription>这是本次实际提交给 IMG-2 的完整提示词。</DialogDescription>
          </DialogHeader>
          <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-std border border-border-subtle bg-surface-02 p-s-4 font-sans text-xs leading-6 text-ink-secondary">
            {promptReviewOutput?.prompt}
          </pre>
          <div className="flex justify-end">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                if (promptReviewOutput) void navigator.clipboard?.writeText(promptReviewOutput.prompt);
              }}
            >
              复制提示词
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={platform === 'ozon' && russianReviewOpen} onOpenChange={setRussianReviewOpen}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-3xl p-s-5">
          <DialogHeader className="pr-s-8 text-left">
            <DialogTitle>确认 MiMo 俄语文案</DialogTitle>
            <DialogDescription className="leading-6">
              以下俄语会由 IMG-2 直接绘制到对应图片中；中文仅用于核对含义，不会出现在成品图。关闭后可在右侧逐张修改俄语。
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[55vh] space-y-s-3 overflow-y-auto pr-s-1">
            {outputs
              .filter((item) => selectedIds.has(item.id) && item.id !== 'oz-main')
              .map((item) => {
                const copy = analysis?.copySuggestions[item.id];
                return (
                  <div key={item.id} className="rounded-std border border-border-subtle bg-surface-02 p-s-3">
                    <p className="text-sm font-medium text-ink-primary">{item.title}</p>
                    <div className="mt-s-2 grid gap-s-2 text-xs leading-5 md:grid-cols-2">
                      <div>
                        <p className="text-ink-faint">俄语主标题</p>
                        <p className="font-medium text-ink-primary">{copy?.headline || '—'}</p>
                        <p className="mt-s-2 text-ink-faint">俄语副标题</p>
                        <p className="text-ink-secondary">{copy?.subtitle || '—'}</p>
                      </div>
                      <div className="rounded-input border border-accent/20 bg-accent-wash p-s-2">
                        <p className="text-ink-faint">中文释义（不成图）</p>
                        <p className="font-medium text-ink-primary">{copy?.headlineZh || '—'}</p>
                        <p className="mt-s-2 text-ink-secondary">{copy?.subtitleZh || '—'}</p>
                      </div>
                    </div>
                  </div>
                );
              })}
          </div>
          <div className="flex flex-col-reverse gap-s-2 border-t border-border-subtle pt-s-4 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" onClick={() => setRussianReviewOpen(false)}>
              返回逐张修改
            </Button>
            <Button type="button" onClick={() => setRussianReviewOpen(false)}>
              我已确认文案
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={generateConfirmationOpen}
        title={`确认生成 ${selectedIds.size} 张${platform === 'ozon' ? ' Ozon 图片' : '套图'}？`}
        description={
          !apiKey.trim()
            ? '灵客 API Key 已移除。MiMo 文案仍可继续审核和修改，但尚不能提交 IMG-2 生图任务；请先前往设置补全灵客 API Key。'
            : !mimoApiKey.trim()
              ? '小米 MiMo API Key 已移除。请先前往设置补全；它将用于生成后的图片与文字质检。'
              : platform === 'ozon'
            ? `将以 ${aspectRatio} 比例、${resolution} 尺寸生成 ${selectedIds.size} 张图片。IMG-2 会把你已审核的俄语标题和副标题直接绘制进对应成品图；首图不添加营销文字。`
            : `将以 ${aspectRatio} 比例、${resolution} 尺寸生成 ${selectedIds.size} 张图片，并直接绘制当前确认的中文文案。`
        }
        cancelLabel={apiKey.trim() && mimoApiKey.trim() ? '返回检查' : '继续审核文案'}
        confirmLabel={
          !apiKey.trim()
            ? '请先配置灵客 API'
            : !mimoApiKey.trim()
              ? '请先配置 MiMo API'
              : '确认并开始生成'
        }
        confirmDisabled={!apiKey.trim() || !mimoApiKey.trim()}
        destructive={false}
        pending={phase === 'creating' || phase === 'running'}
        onOpenChange={setGenerateConfirmationOpen}
        onConfirm={() => void handleGenerate(true)}
      >
        <div className="space-y-3 rounded-std border border-border-subtle bg-surface-02 p-3 text-xs leading-5 text-ink-secondary">
          <p><span className="font-medium text-ink-primary">生成规格：</span>{eligibleSelectedOutputs.length} 张 · {activeStyle.label} · {aspectRatio} · {resolution}</p>
          <div>
            <p className="font-medium text-ink-primary">将使用的事实</p>
            <p>{allowedFacts.length ? allowedFacts.map((fact) => fact.value).join('；') : '仅使用参考图直接可见的信息'}</p>
          </div>
          <div>
            <p className="font-medium text-ink-primary">参考图用途</p>
            <p>{files.length ? files.map((item, index) => `图${index + 1}：${REFERENCE_PURPOSE_LABEL[item.purpose]}`).join('；') : '未上传'}</p>
          </div>
          {selectedIds.size !== eligibleSelectedOutputs.length ? (
            <p className="text-warning">有 {selectedIds.size - eligibleSelectedOutputs.length} 个已选页面因缺少证据而不会生成。</p>
          ) : null}
        </div>
      </ConfirmDialog>
    </div>
  );
}
