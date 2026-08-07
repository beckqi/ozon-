'use client';

import {
  AlertCircle,
  Check,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FileText,
  ImagePlus,
  LoaderCircle,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import * as React from 'react';

import { Sidebar } from '@/components/shell/sidebar';
import { Topbar } from '@/components/shell/topbar';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useMvpGeneration } from '@/hooks/use-mvp-generation';
import { useMvpOcr } from '@/hooks/use-mvp-ocr';
import {
  type MvpJobSnapshot,
  type MvpJobStage,
  type MvpQualityScore,
  type MvpStyleId,
  type MvpTextMode,
  type MvpTextPosition,
  type MvpTextTemplate,
  fetchMvpJobs,
} from '@/lib/mvp/api';
import { cn } from '@/lib/utils';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ACCEPTED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const API_KEY_STORAGE_KEY = 'viskit:mvp:lingke-api-key';

const STYLE_GROUPS: ReadonlyArray<{
  label: string;
  options: ReadonlyArray<{ value: Exclude<MvpStyleId, 'smart-auto'>; label: string }>;
}> = [
  {
    label: '基础商业',
    options: [
      { value: 'white-background', label: '纯白标准主图' },
      { value: 'clean-studio', label: '明亮商业棚拍' },
      { value: 'premium-minimal', label: '高级极简' },
      { value: 'premium-color', label: '品牌色块' },
      { value: 'dark-luxury', label: '暗调奢华' },
    ],
  },
  {
    label: '场景与细节',
    options: [
      { value: 'lifestyle', label: '自然生活场景' },
      { value: 'natural-fresh', label: '清新自然' },
      { value: 'flat-lay', label: '平铺俯拍' },
      { value: 'material-macro', label: '材质微距' },
      { value: 'bundle-display', label: '套装组合陈列' },
      { value: 'multi-angle', label: '多角度展示' },
    ],
  },
  {
    label: '营销广告',
    options: [
      { value: 'promotion', label: '平台爆款促销' },
      { value: 'seasonal', label: '节日营销' },
      { value: 'creative-floating', label: '创意悬浮广告' },
    ],
  },
  {
    label: '品类专用',
    options: [
      { value: 'tech-futuristic', label: '科技未来感' },
      { value: 'food-appetite', label: '食品食欲氛围' },
      { value: 'beauty-luxury', label: '美妆轻奢' },
      { value: 'playful', label: '母婴童趣' },
      { value: 'model-showcase', label: '服饰模特展示' },
      { value: 'ugc-authentic', label: 'UGC 真实买家秀' },
      { value: 'before-after', label: '使用前后对比' },
    ],
  },
];

const STAGES: ReadonlyArray<{
  id: MvpJobStage;
  label: string;
  shortLabel: string;
}> = [
  { id: 'upload', label: '上传原图', shortLabel: '上传' },
  { id: 'ocr', label: '识别并保护原图文案', shortLabel: '文案' },
  { id: 'segment', label: '锁定商品身份与结构', shortLabel: '锁定' },
  { id: 'generate', label: 'AI 生成', shortLabel: '生图' },
  { id: 'compose', label: '保存生成结果', shortLabel: '保存' },
  { id: 'quality', label: '相似度与质量预检', shortLabel: '质检' },
  { id: 'complete', label: '生成完成', shortLabel: '完成' },
];

const fieldClassName =
  'h-10 w-full rounded-input border border-border-strong bg-surface-02 px-s-3 text-sm text-ink-primary outline-none transition-colors placeholder:text-ink-faint focus:border-accent focus:ring-2 focus:ring-accent-glow disabled:cursor-not-allowed disabled:opacity-60';

const QUALITY_LABELS: Record<MvpQualityScore['decision'], string> = {
  pass: '建议通过',
  review: '需要复核',
  replace: '建议重生成',
};

function qualityClassName(decision: MvpQualityScore['decision']): string {
  if (decision === 'pass') return 'border-success/30 bg-success/10 text-success';
  if (decision === 'replace') return 'border-danger/30 bg-danger/10 text-danger';
  return 'border-warning/30 bg-warning/10 text-warning';
}

function validateImage(file: File): string | null {
  if (!ACCEPTED_IMAGE_TYPES.has(file.type)) return '请上传 JPG、PNG 或 WebP 图片。';
  if (file.size > MAX_IMAGE_BYTES) return '图片不能超过 10 MB。';
  return null;
}

function formatFileSize(size: number): string {
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function formatHistoryDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '时间未知';
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function hexToRgba(hex: string, opacity: number): string {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1) : 'e5483f';
  const red = Number.parseInt(clean.slice(0, 2), 16);
  const green = Number.parseInt(clean.slice(2, 4), 16);
  const blue = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${red}, ${green}, ${blue}, ${Math.max(0, Math.min(1, opacity / 100))})`;
}

function TextDesignPreview({
  imageUrl,
  texts,
  template,
  position,
  scale,
  accentColor,
  panelOpacity,
  style,
}: {
  imageUrl: string | null;
  texts: string[];
  template: MvpTextTemplate;
  position: MvpTextPosition;
  scale: number;
  accentColor: string;
  panelOpacity: number;
  style: MvpStyleId;
}) {
  const resolvedTemplate =
    template === 'auto'
      ? style === 'promotion' || style === 'seasonal'
        ? 'bestseller'
        : 'minimal'
      : template;
  const resolvedPosition = position === 'auto' ? 'top-left' : position;
  const cleanTexts = texts.map((text) => text.trim()).filter(Boolean);
  const headline = cleanTexts[0] ?? '主标题预览';
  const details = cleanTexts.slice(1, 4);
  const positionClass =
    resolvedPosition === 'top-center'
      ? 'left-[10%] right-[10%] top-[6%] items-center text-center'
      : resolvedPosition === 'bottom-left'
        ? 'bottom-[6%] left-[5%] w-[64%] items-start text-left'
        : 'left-[5%] top-[6%] w-[64%] items-start text-left';
  const fontScale = scale / 100;
  const accent = hexToRgba(accentColor, panelOpacity);

  return (
    <div className="relative aspect-square overflow-hidden rounded-std border border-border-subtle bg-surface-03">
      {imageUrl ? (
        <img src={imageUrl} alt="文案排版实时预览" className="h-full w-full object-contain" />
      ) : (
        <div className="flex h-full items-center justify-center text-xs text-ink-muted">
          上传图片后显示实时排版预览
        </div>
      )}
      {imageUrl ? (
        <div className={cn('absolute flex flex-col gap-2', positionClass)}>
          {resolvedTemplate === 'bestseller' ? (
            <>
              <span
                className="max-w-full rounded-lg px-3 py-2 font-semibold leading-tight text-white shadow-sm"
                style={{
                  backgroundColor: accent,
                  fontSize: `${Math.max(14, 24 * fontScale)}px`,
                }}
              >
                {headline}
              </span>
              {details.map((text) => (
                <span
                  key={text}
                  className="rounded-full border bg-white/90 px-3 py-1 font-medium"
                  style={{ color: accentColor, borderColor: accentColor }}
                >
                  {text}
                </span>
              ))}
            </>
          ) : resolvedTemplate === 'original' ? (
            <>
              <span
                className="font-semibold leading-tight text-slate-900 [text-shadow:0_1px_1px_rgba(255,255,255,0.8)]"
                style={{ fontSize: `${Math.max(15, 25 * fontScale)}px` }}
              >
                {headline}
              </span>
              {details.map((text) => (
                <span
                  key={text}
                  className="rounded-md px-3 py-1 font-medium text-white"
                  style={{ backgroundColor: accent }}
                >
                  {text}
                </span>
              ))}
            </>
          ) : (
            <div className="flex max-w-full gap-3">
              <span className="w-1.5 shrink-0 rounded-full" style={{ backgroundColor: accent }} />
              <div className="flex min-w-0 flex-col gap-1.5 text-slate-900 [text-shadow:0_1px_1px_rgba(255,255,255,0.75)]">
                <span
                  className="font-semibold leading-tight"
                  style={{ fontSize: `${Math.max(15, 24 * fontScale)}px` }}
                >
                  {headline}
                </span>
                {details.map((text) => (
                  <span key={text} className="text-sm font-medium">
                    {text}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function stageStatusText(
  phase: ReturnType<typeof useMvpGeneration>['phase'],
  stage: MvpJobStage
): string {
  if (phase === 'creating') return '正在上传原图并创建任务';
  if (phase === 'success') return '结果已生成，可以直接对比和下载';
  if (phase === 'error') return '任务已中断';
  if (phase === 'running') {
    return STAGES.find((item) => item.id === stage)?.label ?? '正在处理';
  }
  return '等待开始';
}

export default function MvpPage() {
  const [image, setImage] = React.useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = React.useState<string | null>(null);
  const [apiKey, setApiKey] = React.useState('');
  const [showApiKey, setShowApiKey] = React.useState(false);
  const [rememberApiKey, setRememberApiKey] = React.useState(true);
  const [storedKeyLoaded, setStoredKeyLoaded] = React.useState(false);
  const [count, setCount] = React.useState(1);
  const [autoRetry, setAutoRetry] = React.useState(false);
  const [textMode, setTextMode] = React.useState<MvpTextMode>('template');
  const [textTemplate, setTextTemplate] = React.useState<MvpTextTemplate>('auto');
  const [textPosition, setTextPosition] = React.useState<MvpTextPosition>('auto');
  const [textScale, setTextScale] = React.useState(100);
  const [textAccentColor, setTextAccentColor] = React.useState('#e5483f');
  const [textPanelOpacity, setTextPanelOpacity] = React.useState(82);
  const [aiTextRetry, setAiTextRetry] = React.useState(true);
  const [history, setHistory] = React.useState<MvpJobSnapshot[]>([]);
  const [style, setStyle] = React.useState<MvpStyleId>('smart-auto');
  const [angle, setAngle] = React.useState<
    'original' | 'slight-left' | 'slight-right' | 'top-down'
  >('original');
  const [fidelity, setFidelity] = React.useState(90);
  const [prompt, setPrompt] = React.useState('');
  const [fileError, setFileError] = React.useState<string | null>(null);
  const [isDragging, setIsDragging] = React.useState(false);
  const generation = useMvpGeneration();
  const ocr = useMvpOcr();

  React.useEffect(() => {
    const stored = window.localStorage.getItem(API_KEY_STORAGE_KEY);
    if (stored) setApiKey(stored);
    setStoredKeyLoaded(true);
  }, []);

  React.useEffect(() => {
    if (!storedKeyLoaded) return;
    if (rememberApiKey && apiKey.trim()) {
      window.localStorage.setItem(API_KEY_STORAGE_KEY, apiKey.trim());
    } else {
      window.localStorage.removeItem(API_KEY_STORAGE_KEY);
    }
  }, [apiKey, rememberApiKey, storedKeyLoaded]);

  React.useEffect(() => {
    if (!image) {
      setPreviewUrl(null);
      return;
    }
    const objectUrl = URL.createObjectURL(image);
    setPreviewUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [image]);

  React.useEffect(() => {
    if (generation.phase !== 'idle' && generation.phase !== 'success') return;
    const controller = new AbortController();
    void fetchMvpJobs(8, controller.signal)
      .then(setHistory)
      .catch((error: unknown) => {
        if ((error as { name?: string }).name !== 'AbortError') setHistory([]);
      });
    return () => controller.abort();
  }, [generation.phase]);

  const isBusy =
    generation.phase === 'creating' || generation.phase === 'running' || generation.isRerendering;
  const activeStage = generation.snapshot?.stage ?? 'upload';
  const activeStageIndex = STAGES.findIndex((stage) => stage.id === activeStage);
  const progress =
    generation.phase === 'success'
      ? 100
      : (generation.snapshot?.progress ?? (generation.phase === 'creating' ? 3 : 0));

  const selectImage = React.useCallback(
    (next: File | null) => {
      if (!next) return;
      const error = validateImage(next);
      setFileError(error);
      if (error) return;
      generation.reset();
      setImage(next);
      void ocr.analyze(next);
    },
    [generation.reset, ocr.analyze]
  );

  const reuseHistorySource = React.useCallback(
    async (job: MvpJobSnapshot) => {
      if (!job.source_url || isBusy) return;
      try {
        const response = await fetch(job.source_url, { cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        const mime = ACCEPTED_IMAGE_TYPES.has(blob.type) ? blob.type : 'image/png';
        const extension = mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1];
        const file = new File([blob], `history-${job.job_id}.${extension}`, { type: mime });
        selectImage(file);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } catch {
        setFileError('无法读取这条历史任务的原图，请重新上传。');
      }
    },
    [isBusy, selectImage]
  );

  const handleSubmit = React.useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!image || !apiKey.trim() || isBusy || ocr.phase === 'loading') return;
      void generation.start({
        image,
        apiKey: apiKey.trim(),
        prompt: prompt.trim(),
        style,
        angle,
        fidelity: fidelity >= 90 ? 'strict' : fidelity >= 75 ? 'balanced' : 'creative',
        resolution: '2K',
        quality: 'medium',
        count,
        autoRetry,
        textMode,
        textTemplate,
        textPosition,
        textScale,
        textAccentColor,
        textPanelOpacity,
        aiTextRetry,
        ocrTexts:
          ocr.phase === 'ready' ? ocr.texts.map((text) => text.trim()).filter(Boolean) : undefined,
      });
    },
    [
      angle,
      aiTextRetry,
      apiKey,
      autoRetry,
      count,
      fidelity,
      generation.start,
      image,
      isBusy,
      ocr.phase,
      ocr.texts,
      prompt,
      style,
      textAccentColor,
      textMode,
      textPanelOpacity,
      textPosition,
      textScale,
      textTemplate,
    ]
  );

  const handleRerenderText = React.useCallback(() => {
    const texts = ocr.texts.map((text) => text.trim()).filter(Boolean);
    if (!generation.snapshot?.can_rerender_text || texts.length === 0) return;
    void generation.rerenderText({
      texts,
      template: textTemplate,
      position: textPosition,
      scale: textScale,
      accentColor: textAccentColor,
      panelOpacity: textPanelOpacity,
    });
  }, [
    generation.rerenderText,
    generation.snapshot?.can_rerender_text,
    ocr.texts,
    textAccentColor,
    textPanelOpacity,
    textPosition,
    textScale,
    textTemplate,
  ]);

  const handleReset = React.useCallback(() => {
    generation.reset();
    setPrompt('');
  }, [generation.reset]);

  const clearImage = React.useCallback(() => {
    generation.reset();
    ocr.reset();
    setImage(null);
    setFileError(null);
  }, [generation.reset, ocr.reset]);

  const clearSavedApiKey = React.useCallback(() => {
    window.localStorage.removeItem(API_KEY_STORAGE_KEY);
    setApiKey('');
    setShowApiKey(false);
  }, []);

  const outputUrls = generation.snapshot?.output_urls ?? [];

  return (
    <div className="grid h-screen grid-cols-[240px_1fr] grid-rows-[64px_1fr] overflow-hidden bg-ink-base">
      <div className="row-span-2">
        <Sidebar />
      </div>
      <div className="col-start-2">
        <Topbar />
      </div>

      <main className="col-start-2 row-start-2 overflow-auto bg-ink-base p-s-6">
        <div className="mx-auto flex max-w-[1500px] flex-col gap-s-5">
          <header className="flex flex-col gap-s-4 border-b border-border-subtle pb-s-5 lg:flex-row lg:items-end lg:justify-between">
            <div className="flex max-w-3xl flex-col gap-s-3">
              <div className="flex flex-wrap items-center gap-s-2">
                <Badge variant="secondary">本地主图工作台</Badge>
                <Badge variant="outline" className="font-mono">
                  LingkeAI · GPT Image 2
                </Badge>
              </div>
              <div>
                <h1 className="font-display text-4xl leading-tight text-ink-primary">
                  拼多多主图试洗
                </h1>
                <p className="mt-s-2 max-w-2xl text-sm leading-6 text-ink-muted">
                  上传一张商品图，保留商品身份与重要信息，用新的背景、构图和光影生成一张更协调的主图。
                </p>
              </div>
            </div>
            <div className="grid gap-s-2 sm:grid-cols-2 lg:grid-cols-1">
              <div className="rounded-std border border-accent/30 bg-accent-wash px-s-3 py-s-2">
                <p className="text-[11px] font-medium uppercase tracking-wide text-accent">
                  北极星目标
                </p>
                <p className="mt-1 text-sm font-medium text-ink-primary">
                  商品相似度 ≥ 85% · 已确认文案 100%
                </p>
              </div>
              <div className="flex items-center gap-s-2 rounded-std border border-success/30 bg-success/10 px-s-3 py-s-2 text-xs text-ink-secondary">
                <ShieldCheck aria-hidden="true" className="h-4 w-4 shrink-0 text-success" />
                API Key 仅存当前浏览器，可随时清除
              </div>
            </div>
          </header>

          <div className="grid min-h-0 grid-cols-1 gap-s-5 xl:grid-cols-[390px_minmax(0,1fr)]">
            <form onSubmit={handleSubmit} className="flex flex-col gap-s-4">
              <Card>
                <CardHeader>
                  <div className="flex items-start justify-between gap-s-3">
                    <div>
                      <CardTitle>1. 原图与密钥</CardTitle>
                      <CardDescription className="mt-s-1">
                        支持单张 JPG、PNG、WebP，最大 10 MB
                      </CardDescription>
                    </div>
                    <ImagePlus aria-hidden="true" className="h-5 w-5 text-accent" />
                  </div>
                </CardHeader>
                <CardContent className="flex flex-col gap-s-4">
                  <div
                    className={cn(
                      'relative overflow-hidden rounded-std border border-dashed transition-colors',
                      isDragging
                        ? 'border-accent bg-accent-wash'
                        : 'border-border-strong bg-surface-02 hover:border-accent/70'
                    )}
                    onDragEnter={(event) => {
                      event.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragOver={(event) => event.preventDefault()}
                    onDragLeave={(event) => {
                      event.preventDefault();
                      setIsDragging(false);
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      setIsDragging(false);
                      selectImage(event.dataTransfer.files.item(0));
                    }}
                  >
                    <label
                      htmlFor="mvp-image-upload"
                      className="flex min-h-48 cursor-pointer flex-col items-center justify-center gap-s-3 p-s-4 text-center"
                    >
                      {previewUrl ? (
                        <img
                          src={previewUrl}
                          alt="待试洗商品原图"
                          className="absolute inset-0 h-full w-full object-contain"
                        />
                      ) : (
                        <>
                          <span className="flex h-12 w-12 items-center justify-center rounded-pill bg-accent-wash text-accent">
                            <UploadCloud aria-hidden="true" className="h-5 w-5" />
                          </span>
                          <span className="text-sm font-medium text-ink-primary">
                            点击或拖入商品主图
                          </span>
                          <span className="text-xs text-ink-muted">
                            建议使用清晰、无遮挡的正方形图片
                          </span>
                        </>
                      )}
                      <input
                        id="mvp-image-upload"
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="sr-only"
                        onChange={(event) => {
                          selectImage(event.currentTarget.files?.item(0) ?? null);
                          event.currentTarget.value = '';
                        }}
                      />
                    </label>
                  </div>

                  {image ? (
                    <div className="flex items-center justify-between gap-s-3 text-xs">
                      <div className="min-w-0">
                        <p className="truncate text-ink-secondary">{image.name}</p>
                        <p className="text-ink-muted">{formatFileSize(image.size)}</p>
                      </div>
                      <Button type="button" variant="ghost" size="sm" onClick={clearImage}>
                        移除
                      </Button>
                    </div>
                  ) : null}

                  {fileError ? (
                    <p className="flex items-center gap-s-2 text-xs text-danger" role="alert">
                      <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0" />
                      {fileError}
                    </p>
                  ) : null}

                  <div className="flex flex-col gap-s-2">
                    <label htmlFor="mvp-api-key" className="text-sm font-medium text-ink-secondary">
                      灵客 AI API Key
                    </label>
                    <div className="relative">
                      <input
                        id="mvp-api-key"
                        type={showApiKey ? 'text' : 'password'}
                        value={apiKey}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="sk-..."
                        className={cn(fieldClassName, 'pr-11 font-mono')}
                        onChange={(event) => setApiKey(event.currentTarget.value)}
                      />
                      <button
                        type="button"
                        aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-ink-muted hover:text-ink-primary"
                        onClick={() => setShowApiKey((value) => !value)}
                      >
                        {showApiKey ? (
                          <EyeOff aria-hidden="true" className="h-4 w-4" />
                        ) : (
                          <Eye aria-hidden="true" className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-s-2 text-xs">
                      <label className="flex cursor-pointer items-center gap-s-2 text-ink-secondary">
                        <input
                          type="checkbox"
                          checked={rememberApiKey}
                          className="h-4 w-4 accent-[var(--accent)]"
                          onChange={(event) => setRememberApiKey(event.currentTarget.checked)}
                        />
                        保存到此浏览器
                      </label>
                      <button
                        type="button"
                        className="text-ink-muted underline-offset-4 hover:text-danger hover:underline"
                        onClick={clearSavedApiKey}
                      >
                        清除本机 Key
                      </button>
                    </div>
                    <p className="text-xs leading-5 text-ink-muted">
                      勾选后仅保存在当前浏览器；生成时才发送给本机后端，不写入项目数据库。
                    </p>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <div className="flex items-start justify-between gap-s-3">
                    <div>
                      <CardTitle>2. 文案确认（可编辑）</CardTitle>
                      <CardDescription className="mt-s-1">
                        识别后可修改、删除或新增，生成时以这里的文字为准
                      </CardDescription>
                    </div>
                    <FileText aria-hidden="true" className="h-5 w-5 text-accent" />
                  </div>
                </CardHeader>
                <CardContent className="flex flex-col gap-s-3">
                  {!image ? (
                    <p className="rounded-std border border-dashed border-border-strong bg-surface-02 p-s-4 text-center text-xs leading-5 text-ink-muted">
                      上传商品图后会自动识别图片文字。
                    </p>
                  ) : ocr.phase === 'loading' ? (
                    <div className="flex items-center gap-s-3 rounded-std border border-border-subtle bg-surface-02 p-s-3 text-sm text-ink-secondary">
                      <LoaderCircle
                        aria-hidden="true"
                        className="h-4 w-4 animate-spin text-accent"
                      />
                      正在调用本机 OCR 识别文字…
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-s-3">
                        <div className="flex items-center gap-s-2">
                          <Badge variant="secondary">
                            {ocr.texts.length > 0
                              ? `识别 ${ocr.texts.length} 条`
                              : '没有识别到文字'}
                          </Badge>
                          {ocr.phase === 'unavailable' ? (
                            <span className="text-xs text-warning">OCR 暂不可用</span>
                          ) : null}
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => void ocr.analyze(image)}
                        >
                          <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                          重新识别
                        </Button>
                      </div>

                      {ocr.texts.length > 0 ? (
                        <div className="flex flex-col gap-s-2">
                          {ocr.items.map((item, index) => (
                            <div key={item.id} className="flex items-center gap-s-2">
                              <span className="w-6 shrink-0 text-center font-mono text-[11px] text-ink-muted">
                                {index + 1}
                              </span>
                              <input
                                type="text"
                                value={item.value}
                                maxLength={200}
                                disabled={isBusy}
                                aria-label={`文案 ${index + 1}`}
                                className={fieldClassName}
                                onChange={(event) =>
                                  ocr.updateText(item.id, event.currentTarget.value)
                                }
                              />
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                disabled={isBusy}
                                aria-label={`删除文案 ${index + 1}`}
                                onClick={() => ocr.removeText(item.id)}
                              >
                                <Trash2 aria-hidden="true" className="h-4 w-4" />
                              </Button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs leading-5 text-ink-muted">
                          如果图片本身没有文字可以直接生成；也可以手动添加需要展示的新文案。
                        </p>
                      )}

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isBusy || ocr.texts.length >= 30}
                        className="self-start"
                        onClick={ocr.addText}
                      >
                        <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                        新增文案
                      </Button>

                      {ocr.errorMessage ? (
                        <p className="text-xs leading-5 text-danger" role="alert">
                          {ocr.errorMessage}
                        </p>
                      ) : null}
                      <p className="text-xs leading-5 text-ink-muted">
                        修改后的文字会加入生成保护词，并作为结果文案准确率的比较基准。
                      </p>
                    </>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>3. 文案设计模式</CardTitle>
                  <CardDescription>准确模板与 AI 自由排版都可使用</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-s-4">
                  <div className="grid grid-cols-2 gap-s-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      className={cn(
                        'rounded-std border p-s-3 text-left transition-colors',
                        textMode === 'template'
                          ? 'border-accent bg-accent-wash'
                          : 'border-border-subtle bg-surface-02 hover:border-border-strong'
                      )}
                      onClick={() => setTextMode('template')}
                    >
                      <span className="block text-sm font-medium text-ink-primary">
                        精准模板排版
                      </span>
                      <span className="mt-1 block text-[11px] leading-5 text-ink-muted">
                        文字 100% 准确，生成后可免费改版
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      className={cn(
                        'rounded-std border p-s-3 text-left transition-colors',
                        textMode === 'ai'
                          ? 'border-accent bg-accent-wash'
                          : 'border-border-subtle bg-surface-02 hover:border-border-strong'
                      )}
                      onClick={() => setTextMode('ai')}
                    >
                      <span className="block text-sm font-medium text-ink-primary">
                        AI 自由排版
                      </span>
                      <span className="mt-1 block text-[11px] leading-5 text-ink-muted">
                        Img-2 直接融合文字，效果更自由
                      </span>
                    </button>
                  </div>

                  {textMode === 'template' ? (
                    <>
                      <TextDesignPreview
                        imageUrl={previewUrl}
                        texts={ocr.texts}
                        template={textTemplate}
                        position={textPosition}
                        scale={textScale}
                        accentColor={textAccentColor}
                        panelOpacity={textPanelOpacity}
                        style={style}
                      />
                      <div className="grid grid-cols-2 gap-s-3">
                        <div className="flex flex-col gap-s-2">
                          <label
                            htmlFor="mvp-text-template"
                            className="text-sm font-medium text-ink-secondary"
                          >
                            排版模板
                          </label>
                          <select
                            id="mvp-text-template"
                            value={textTemplate}
                            disabled={isBusy}
                            className={fieldClassName}
                            onChange={(event) =>
                              setTextTemplate(event.currentTarget.value as MvpTextTemplate)
                            }
                          >
                            <option value="auto">智能推荐</option>
                            <option value="bestseller">平台爆款</option>
                            <option value="minimal">高级极简</option>
                            <option value="original">原图复刻</option>
                          </select>
                        </div>
                        <div className="flex flex-col gap-s-2">
                          <label
                            htmlFor="mvp-text-position"
                            className="text-sm font-medium text-ink-secondary"
                          >
                            文案位置
                          </label>
                          <select
                            id="mvp-text-position"
                            value={textPosition}
                            disabled={isBusy}
                            className={fieldClassName}
                            onChange={(event) =>
                              setTextPosition(event.currentTarget.value as MvpTextPosition)
                            }
                          >
                            <option value="auto">自动避让商品</option>
                            <option value="top-left">左上</option>
                            <option value="top-center">顶部居中</option>
                            <option value="bottom-left">左下</option>
                          </select>
                        </div>
                      </div>

                      <div className="grid grid-cols-[92px_1fr] items-center gap-s-3">
                        <label
                          htmlFor="mvp-text-color"
                          className="text-sm font-medium text-ink-secondary"
                        >
                          主题色
                        </label>
                        <div className="flex items-center gap-s-2">
                          <input
                            id="mvp-text-color"
                            type="color"
                            value={textAccentColor}
                            disabled={isBusy}
                            className="h-10 w-12 cursor-pointer rounded-input border border-border-strong bg-surface-02 p-1"
                            onChange={(event) => setTextAccentColor(event.currentTarget.value)}
                          />
                          <input
                            type="text"
                            value={textAccentColor}
                            maxLength={7}
                            disabled={isBusy}
                            aria-label="文案主题色十六进制"
                            className={cn(fieldClassName, 'font-mono')}
                            onChange={(event) => {
                              const value = event.currentTarget.value;
                              if (/^#[0-9a-fA-F]{0,6}$/.test(value)) setTextAccentColor(value);
                            }}
                          />
                        </div>
                      </div>

                      <div className="flex flex-col gap-s-2">
                        <div className="flex items-center justify-between text-sm">
                          <label
                            htmlFor="mvp-text-scale"
                            className="font-medium text-ink-secondary"
                          >
                            字号
                          </label>
                          <span className="font-mono text-xs text-accent">{textScale}%</span>
                        </div>
                        <input
                          id="mvp-text-scale"
                          type="range"
                          min={70}
                          max={140}
                          step={5}
                          value={textScale}
                          disabled={isBusy}
                          className="h-2 w-full cursor-pointer accent-[var(--accent)]"
                          onChange={(event) => setTextScale(Number(event.currentTarget.value))}
                        />
                      </div>

                      <div className="flex flex-col gap-s-2">
                        <div className="flex items-center justify-between text-sm">
                          <label
                            htmlFor="mvp-text-opacity"
                            className="font-medium text-ink-secondary"
                          >
                            色块透明度
                          </label>
                          <span className="font-mono text-xs text-accent">{textPanelOpacity}%</span>
                        </div>
                        <input
                          id="mvp-text-opacity"
                          type="range"
                          min={20}
                          max={100}
                          step={5}
                          value={textPanelOpacity}
                          disabled={isBusy}
                          className="h-2 w-full cursor-pointer accent-[var(--accent)]"
                          onChange={(event) =>
                            setTextPanelOpacity(Number(event.currentTarget.value))
                          }
                        />
                      </div>

                      {generation.snapshot?.can_rerender_text ? (
                        <Button
                          type="button"
                          variant="outline"
                          disabled={
                            generation.isRerendering || ocr.texts.every((text) => !text.trim())
                          }
                          onClick={handleRerenderText}
                        >
                          {generation.isRerendering ? (
                            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                          ) : (
                            <RotateCcw className="h-4 w-4" aria-hidden="true" />
                          )}
                          {generation.isRerendering ? '正在免费重排' : '应用到结果（不调用 AI）'}
                        </Button>
                      ) : null}
                    </>
                  ) : (
                    <div className="space-y-s-3 rounded-std border border-warning/30 bg-warning/10 p-s-3">
                      <div className="flex items-start gap-s-2">
                        <Sparkles
                          aria-hidden="true"
                          className="mt-0.5 h-4 w-4 shrink-0 text-warning"
                        />
                        <p className="text-xs leading-5 text-ink-secondary">
                          Img-2
                          将直接绘制并融合已确认文案。画面通常更自然，但中文仍可能错字，且无法像模板模式一样免费换版。
                        </p>
                      </div>
                      <label className="flex cursor-pointer items-start gap-s-2 text-xs text-ink-secondary">
                        <input
                          type="checkbox"
                          checked={aiTextRetry}
                          disabled={isBusy}
                          className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
                          onChange={(event) => setAiTextRetry(event.currentTarget.checked)}
                        />
                        <span>
                          OCR 不到 100% 时自动再生成 1 次
                          <span className="mt-0.5 block text-ink-muted">
                            最多额外调用 {count} 次，系统优先保留文字更准确的版本。
                          </span>
                        </span>
                      </label>
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>4. 生成偏好</CardTitle>
                  <CardDescription>生成前确认风格、视角、保真强度与调用成本</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-s-4">
                  <div className="grid grid-cols-2 gap-s-3">
                    <div className="flex flex-col gap-s-2">
                      <label htmlFor="mvp-style" className="text-sm font-medium text-ink-secondary">
                        画面风格
                      </label>
                      <select
                        id="mvp-style"
                        className={fieldClassName}
                        value={style}
                        onChange={(event) => setStyle(event.currentTarget.value as MvpStyleId)}
                      >
                        <option value="smart-auto">
                          智能推荐
                          {ocr.styleRecommendations[0]
                            ? ` · ${ocr.styleRecommendations[0].label}`
                            : ''}
                        </option>
                        {STYLE_GROUPS.map((group) => (
                          <optgroup key={group.label} label={group.label}>
                            {group.options.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                    </div>
                    <div className="flex flex-col gap-s-2">
                      <label htmlFor="mvp-angle" className="text-sm font-medium text-ink-secondary">
                        商品角度
                      </label>
                      <select
                        id="mvp-angle"
                        className={fieldClassName}
                        value={angle}
                        onChange={(event) =>
                          setAngle(
                            event.currentTarget.value as
                              | 'original'
                              | 'slight-left'
                              | 'slight-right'
                              | 'top-down'
                          )
                        }
                      >
                        <option value="original">保持原角度</option>
                        <option value="slight-left">轻微左转</option>
                        <option value="slight-right">轻微右转</option>
                        <option value="top-down">轻微俯拍</option>
                      </select>
                    </div>
                  </div>

                  {ocr.styleRecommendations.length > 0 ? (
                    <div className="rounded-std border border-accent/20 bg-accent-wash/40 p-s-3">
                      <div className="mb-s-2 flex flex-wrap items-center gap-s-2">
                        <span className="text-sm font-medium text-ink-primary">本地智能推荐</span>
                        <Badge variant="secondary">{ocr.detectedCategory}</Badge>
                        <span className="text-xs text-ink-muted">不额外调用 AI</span>
                      </div>
                      <div className="grid gap-s-2 sm:grid-cols-3">
                        {ocr.styleRecommendations.map((recommendation, index) => (
                          <button
                            key={recommendation.style}
                            type="button"
                            className={cn(
                              'rounded-input border px-s-3 py-s-2 text-left transition-colors',
                              style === recommendation.style ||
                                (style === 'smart-auto' && index === 0)
                                ? 'border-accent bg-surface-01 shadow-sm'
                                : 'border-border-subtle bg-surface-02 hover:border-border-strong'
                            )}
                            onClick={() => setStyle(recommendation.style)}
                          >
                            <span className="block text-sm font-medium text-ink-primary">
                              {index === 0 ? '首选 · ' : ''}
                              {recommendation.label}
                            </span>
                            <span className="mt-1 block text-[11px] leading-4 text-ink-muted">
                              {recommendation.reason}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs leading-5 text-ink-muted">
                      上传商品图后，本地会根据文案、明暗和色彩推荐 3
                      个通用方向；也可以直接从全部风格中选择。
                    </p>
                  )}

                  <div className="flex flex-col gap-s-2">
                    <div className="flex items-center justify-between gap-s-3">
                      <label
                        htmlFor="mvp-fidelity"
                        className="text-sm font-medium text-ink-secondary"
                      >
                        商品保真强度
                      </label>
                      <span className="rounded-pill bg-accent-wash px-s-2 py-1 font-mono text-xs text-accent">
                        {fidelity}%
                      </span>
                    </div>
                    <input
                      id="mvp-fidelity"
                      type="range"
                      min={60}
                      max={100}
                      step={5}
                      value={fidelity}
                      className="h-2 w-full cursor-pointer accent-[var(--accent)]"
                      onChange={(event) => setFidelity(Number(event.currentTarget.value))}
                    />
                    <div className="flex justify-between text-[11px] text-ink-muted">
                      <span>更有创意</span>
                      <span>更接近原商品</span>
                    </div>
                  </div>

                  <div className="flex flex-col gap-s-2">
                    <label htmlFor="mvp-count" className="text-sm font-medium text-ink-secondary">
                      生成数量
                    </label>
                    <select
                      id="mvp-count"
                      className={fieldClassName}
                      value={count}
                      disabled={isBusy}
                      onChange={(event) => setCount(Number(event.currentTarget.value))}
                    >
                      {Array.from({ length: 10 }, (_, index) => index + 1).map((value) => (
                        <option key={value} value={value}>
                          {value} 张
                        </option>
                      ))}
                    </select>
                    <p className="text-xs leading-5 text-ink-muted">
                      最多 10 张，将逐张调用灵客生成并按实际张数计费。
                    </p>
                  </div>

                  <label
                    htmlFor="mvp-auto-retry"
                    className="flex cursor-pointer items-start gap-s-3 rounded-std border border-border-subtle bg-surface-02 p-s-3"
                  >
                    <input
                      id="mvp-auto-retry"
                      type="checkbox"
                      checked={autoRetry}
                      disabled={isBusy}
                      className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
                      onChange={(event) => setAutoRetry(event.currentTarget.checked)}
                    />
                    <span>
                      <span className="block text-sm font-medium text-ink-secondary">
                        低分自动重试 1 次
                      </span>
                      <span className="mt-1 block text-xs leading-5 text-ink-muted">
                        仅当质检判定“建议重生成”时触发；最多额外调用 {count} 次，可能增加费用。
                      </span>
                    </span>
                  </label>

                  <div className="flex flex-col gap-s-2">
                    <label htmlFor="mvp-prompt" className="text-sm font-medium text-ink-secondary">
                      补充要求（可选）
                    </label>
                    <textarea
                      id="mvp-prompt"
                      value={prompt}
                      maxLength={800}
                      rows={4}
                      placeholder="例如：保留红色价格标签，背景改成夏日厨房，商品放在画面中央……"
                      className="w-full resize-y rounded-input border border-border-strong bg-surface-02 px-s-3 py-s-2 text-sm leading-6 text-ink-primary outline-none transition-colors placeholder:text-ink-faint focus:border-accent focus:ring-2 focus:ring-accent-glow"
                      onChange={(event) => setPrompt(event.currentTarget.value)}
                    />
                    <span className="self-end font-mono text-[11px] text-ink-muted">
                      {prompt.length}/800
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-s-2 text-xs text-ink-muted">
                    <span className="rounded-pill border border-border-subtle px-s-2 py-1">
                      2K · 1:1
                    </span>
                    <span className="rounded-pill border border-border-subtle px-s-2 py-1">
                      平衡质量
                    </span>
                    <span className="rounded-pill border border-border-subtle px-s-2 py-1">
                      {count} 张生成
                    </span>
                    <span className="rounded-pill border border-border-subtle px-s-2 py-1">
                      {textMode === 'template' ? '精准模板文案' : 'AI 自由排版'}
                    </span>
                    {autoRetry ? (
                      <span className="rounded-pill border border-warning/30 bg-warning/10 px-s-2 py-1 text-warning">
                        低分自动重试
                      </span>
                    ) : null}
                  </div>

                  <Button
                    type="submit"
                    size="lg"
                    disabled={!image || !apiKey.trim() || isBusy || ocr.phase === 'loading'}
                    className="w-full"
                  >
                    {isBusy || ocr.phase === 'loading' ? (
                      <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles aria-hidden="true" className="h-4 w-4" />
                    )}
                    {ocr.phase === 'loading'
                      ? '正在识别文字'
                      : isBusy
                        ? `正在生成 ${count} 张，请稍候`
                        : `开始生成 ${count} 张主图`}
                  </Button>
                </CardContent>
              </Card>
            </form>

            <section className="flex min-w-0 flex-col gap-s-4" aria-label="生成结果">
              <Card>
                <CardHeader className="pb-s-4">
                  <div className="flex flex-col gap-s-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <CardTitle>生成进度</CardTitle>
                      <CardDescription className="mt-s-1">
                        {stageStatusText(generation.phase, activeStage)}
                      </CardDescription>
                    </div>
                    <div className="flex items-center gap-s-2">
                      <span className="font-mono text-sm text-ink-secondary">{progress}%</span>
                      {generation.phase !== 'idle' ? (
                        <Button type="button" variant="ghost" size="sm" onClick={handleReset}>
                          <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                          重置
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <div
                    className="h-2 overflow-hidden rounded-pill bg-surface-03"
                    role="progressbar"
                    tabIndex={0}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={progress}
                    aria-label="主图生成进度"
                  >
                    <div
                      className="h-full rounded-pill bg-accent transition-[width] duration-slow ease-out"
                      style={{ width: `${progress}%` }}
                    />
                  </div>

                  <ol className="mt-s-4 grid grid-cols-7 gap-s-1" aria-label="生成阶段">
                    {STAGES.map((stage, index) => {
                      const completed =
                        generation.phase === 'success' ||
                        (generation.phase !== 'idle' && index < activeStageIndex);
                      const active =
                        generation.phase !== 'idle' &&
                        generation.phase !== 'success' &&
                        index === activeStageIndex;
                      return (
                        <li key={stage.id} className="flex min-w-0 flex-col items-center gap-s-2">
                          <span
                            className={cn(
                              'flex h-7 w-7 items-center justify-center rounded-pill border text-[11px] font-medium transition-colors',
                              completed
                                ? 'border-success bg-success text-ink-base-l'
                                : active
                                  ? 'border-accent bg-accent-wash text-accent'
                                  : 'border-border-strong bg-surface-02 text-ink-muted'
                            )}
                          >
                            {completed ? (
                              <Check aria-hidden="true" className="h-3.5 w-3.5" />
                            ) : (
                              index + 1
                            )}
                          </span>
                          <span
                            className={cn(
                              'max-w-full truncate text-center text-[11px]',
                              active || completed ? 'text-ink-secondary' : 'text-ink-faint'
                            )}
                            title={stage.label}
                          >
                            {stage.shortLabel}
                          </span>
                        </li>
                      );
                    })}
                  </ol>

                  {generation.errorMessage ? (
                    <div
                      className="mt-s-4 flex items-start gap-s-3 rounded-std border border-danger/40 bg-danger/10 p-s-3 text-sm text-ink-secondary"
                      role="alert"
                    >
                      <AlertCircle
                        aria-hidden="true"
                        className="mt-0.5 h-4 w-4 shrink-0 text-danger"
                      />
                      <div>
                        <p className="font-medium text-ink-primary">生成没有完成</p>
                        <p className="mt-s-1 break-words text-xs leading-5">
                          {generation.errorMessage}
                        </p>
                      </div>
                    </div>
                  ) : null}
                </CardContent>
              </Card>

              <Card className="min-h-0 flex-1">
                <CardHeader className="pb-s-4">
                  <div className="flex flex-col gap-s-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <CardTitle>原图 / 生成结果</CardTitle>
                      <CardDescription className="mt-s-1">
                        先看整体和谐度，再检查商品结构、包装文字和颜色是否发生变化
                      </CardDescription>
                    </div>
                    {outputUrls.length > 0 ? (
                      <div className="flex shrink-0 items-center gap-s-2">
                        <Badge variant="secondary">已生成 {outputUrls.length} 张</Badge>
                        {generation.snapshot?.archive_url ? (
                          <a
                            href={generation.snapshot.archive_url}
                            download
                            className={buttonVariants({ variant: 'outline', size: 'sm' })}
                          >
                            <Download aria-hidden="true" className="h-3.5 w-3.5" />
                            打包下载
                          </a>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 gap-s-4 md:grid-cols-2">
                    <figure className="overflow-hidden rounded-std border border-border-subtle bg-surface-02">
                      <figcaption className="flex h-10 items-center justify-between border-b border-border-subtle px-s-3 text-xs text-ink-secondary">
                        <span>原始主图</span>
                        {image ? <span className="font-mono text-ink-muted">SOURCE</span> : null}
                      </figcaption>
                      <div className="flex aspect-square items-center justify-center p-s-3">
                        {previewUrl ? (
                          <img
                            src={previewUrl}
                            alt="原始商品主图"
                            className="h-full w-full object-contain"
                          />
                        ) : (
                          <div className="flex flex-col items-center gap-s-3 text-center text-ink-muted">
                            <ImagePlus aria-hidden="true" className="h-8 w-8 text-ink-faint" />
                            <p className="text-xs">上传图片后在这里预览</p>
                          </div>
                        )}
                      </div>
                    </figure>

                    <div
                      className={cn(
                        'grid gap-s-3',
                        outputUrls.length > 1 ? 'sm:grid-cols-2' : 'grid-cols-1'
                      )}
                    >
                      {outputUrls.length > 0 ? (
                        outputUrls.map((url, index) => {
                          const quality = generation.snapshot?.quality_scores.find(
                            (score) => score.index === index + 1
                          );
                          return (
                            <figure
                              key={url}
                              className="overflow-hidden rounded-std border border-border-subtle bg-surface-02"
                            >
                              <figcaption className="flex h-10 items-center justify-between border-b border-border-subtle px-s-3 text-xs text-ink-secondary">
                                <span className="flex items-center gap-s-2">
                                  结果 {index + 1}
                                  {index === 0 && outputUrls.length > 1 ? (
                                    <Badge className="border-accent/30 bg-accent-wash text-accent">
                                      自动优选
                                    </Badge>
                                  ) : null}
                                </span>
                                <a
                                  href={url}
                                  download={`lingke-result-${index + 1}.png`}
                                  aria-label={`下载结果 ${index + 1}`}
                                  className={cn(
                                    buttonVariants({ variant: 'ghost', size: 'sm' }),
                                    'h-7 px-s-2'
                                  )}
                                >
                                  <Download aria-hidden="true" className="h-3.5 w-3.5" />
                                  下载
                                </a>
                              </figcaption>
                              <div className="flex aspect-square items-center justify-center p-s-2">
                                <img
                                  src={url}
                                  alt={`灵客生成的商品主图 ${index + 1}`}
                                  className="h-full w-full object-contain"
                                />
                              </div>
                              {quality ? (
                                <div className="border-t border-border-subtle p-s-3">
                                  <div className="flex items-center justify-between gap-s-2">
                                    <span className="text-xs font-medium text-ink-secondary">
                                      质量预检 {quality.overall} 分
                                    </span>
                                    <Badge className={qualityClassName(quality.decision)}>
                                      {QUALITY_LABELS[quality.decision]}
                                    </Badge>
                                  </div>
                                  <dl className="mt-s-3 grid grid-cols-2 gap-x-s-3 gap-y-s-2 text-[11px]">
                                    <div className="flex items-center justify-between gap-s-2">
                                      <dt className="text-ink-muted">商品相似度</dt>
                                      <dd className="font-mono text-ink-primary">
                                        {quality.product_similarity}%
                                      </dd>
                                    </div>
                                    <div className="flex items-center justify-between gap-s-2">
                                      <dt className="text-ink-muted">颜色一致性</dt>
                                      <dd className="font-mono text-ink-primary">
                                        {quality.color_consistency}%
                                      </dd>
                                    </div>
                                    <div className="flex items-center justify-between gap-s-2">
                                      <dt className="text-ink-muted">画面变化量</dt>
                                      <dd className="font-mono text-ink-primary">
                                        {quality.visual_change}%
                                      </dd>
                                    </div>
                                    <div className="flex items-center justify-between gap-s-2">
                                      <dt className="text-ink-muted">文案保留</dt>
                                      <dd className="font-mono text-ink-primary">
                                        {quality.text_accuracy === null
                                          ? '待 OCR'
                                          : `${quality.text_accuracy}%`}
                                      </dd>
                                    </div>
                                  </dl>
                                  <p className="mt-s-3 text-[11px] leading-5 text-ink-muted">
                                    {quality.notes[0]}
                                  </p>
                                </div>
                              ) : null}
                            </figure>
                          );
                        })
                      ) : (
                        <figure className="overflow-hidden rounded-std border border-border-subtle bg-surface-02">
                          <figcaption className="flex h-10 items-center justify-between border-b border-border-subtle px-s-3 text-xs text-ink-secondary">
                            <span>试洗结果</span>
                            <span className="font-mono text-ink-muted">GPT IMAGE 2</span>
                          </figcaption>
                          <div className="relative flex aspect-square items-center justify-center p-s-3">
                            {isBusy ? (
                              <div className="flex flex-col items-center gap-s-3 text-center">
                                <span className="flex h-12 w-12 items-center justify-center rounded-pill bg-accent-wash text-accent">
                                  <LoaderCircle
                                    aria-hidden="true"
                                    className="h-5 w-5 animate-spin"
                                  />
                                </span>
                                <div>
                                  <p className="text-sm font-medium text-ink-primary">
                                    {stageStatusText(generation.phase, activeStage)}
                                  </p>
                                  <p className="mt-s-1 text-xs text-ink-muted">
                                    多张结果会逐张生成并显示
                                  </p>
                                </div>
                              </div>
                            ) : (
                              <div className="flex max-w-xs flex-col items-center gap-s-3 text-center text-ink-muted">
                                <Sparkles aria-hidden="true" className="h-8 w-8 text-ink-faint" />
                                <p className="text-xs leading-5">
                                  填入 API Key 并开始生成后，全部结果会显示在这里
                                </p>
                              </div>
                            )}
                          </div>
                        </figure>
                      )}
                    </div>
                  </div>

                  {generation.snapshot ? (
                    <div className="mt-s-4 grid gap-s-3 rounded-std border border-border-subtle bg-surface-02 p-s-4 sm:grid-cols-[180px_1fr]">
                      <div>
                        <div className="flex flex-wrap items-center gap-s-2">
                          <ShieldCheck aria-hidden="true" className="h-4 w-4 text-accent" />
                          <p className="text-sm font-medium text-ink-primary">商品锁定</p>
                          <Badge
                            className={
                              generation.snapshot.identity_lock_mode === 'pixel'
                                ? 'border-success/30 bg-success/10 text-success'
                                : undefined
                            }
                            variant="secondary"
                          >
                            {generation.snapshot.identity_lock_mode === 'pixel'
                              ? '原商品像素锁定'
                              : 'AI 规则锁定'}
                          </Badge>
                        </div>
                        <p className="mt-s-2 text-xs leading-5 text-ink-muted">
                          {generation.snapshot.identity_lock_mode === 'pixel'
                            ? `已将原商品像素合成回结果，主体覆盖约 ${Math.round(
                                (generation.snapshot.identity_lock_coverage ?? 0) * 100
                              )}%。`
                            : '已启用商品身份、结构、包装、颜色和数量保护规则。'}
                        </p>
                      </div>
                      <div className="border-t border-border-subtle pt-s-3 sm:border-l sm:border-t-0 sm:pl-s-4 sm:pt-0">
                        <div className="flex flex-wrap items-center gap-s-2">
                          <p className="text-sm font-medium text-ink-primary">文案保护</p>
                          <Badge variant="secondary">
                            {generation.snapshot.ocr.confirmed
                              ? `已确认 ${generation.snapshot.ocr.texts.length} 条`
                              : generation.snapshot.ocr.status === 'ready'
                                ? `识别 ${generation.snapshot.ocr.texts.length} 条`
                                : generation.snapshot.ocr.status === 'unavailable'
                                  ? 'OCR 待安装'
                                  : generation.snapshot.ocr.status === 'empty'
                                    ? '未发现文案'
                                    : '识别中'}
                          </Badge>
                          {generation.snapshot.text_rendered ? (
                            <Badge className="border-success/30 bg-success/10 text-success">
                              程序精确排版
                            </Badge>
                          ) : generation.snapshot.text_mode === 'ai' ? (
                            <Badge className="border-accent/30 bg-accent-wash text-accent">
                              AI 自由排版
                            </Badge>
                          ) : null}
                          {generation.snapshot.text_retry_count > 0 ? (
                            <Badge className="border-warning/30 bg-warning/10 text-warning">
                              文案自动重试 {generation.snapshot.text_retry_count} 次
                            </Badge>
                          ) : null}
                        </div>
                        {generation.snapshot.ocr.texts.length > 0 ? (
                          <div className="mt-s-2 flex flex-wrap gap-s-2">
                            {generation.snapshot.ocr.texts.map((text) => (
                              <span
                                key={text}
                                className="max-w-full truncate rounded-pill border border-border-subtle bg-surface-03 px-s-2 py-1 text-[11px] text-ink-secondary"
                                title={text}
                              >
                                {text}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p className="mt-s-2 text-xs leading-5 text-ink-muted">
                            {generation.snapshot.ocr.status === 'unavailable'
                              ? '当前电脑未安装本地 OCR；不影响生图，相似度评分仍会执行。'
                              : '识别结果会自动加入生成保护词。'}
                          </p>
                        )}
                      </div>
                    </div>
                  ) : null}

                  {generation.phase === 'success' ? (
                    <div className="mt-s-4 flex items-start gap-s-3 rounded-std border border-success/30 bg-success/10 p-s-3 text-xs leading-5 text-ink-secondary">
                      <CheckCircle2
                        aria-hidden="true"
                        className="mt-0.5 h-4 w-4 shrink-0 text-success"
                      />
                      <p>
                        已完成本地轻量质检和商品锁定。分数用于快速筛选，最终发布前仍请重点检查包装文字、商品数量、接口结构和颜色。
                        {generation.snapshot?.retry_count
                          ? ` 本次自动重试 ${generation.snapshot.retry_count} 次，并保留了更高分结果。`
                          : ''}
                      </p>
                    </div>
                  ) : null}
                </CardContent>
              </Card>

              {history.length > 0 ? (
                <Card>
                  <CardHeader className="pb-s-3">
                    <CardTitle>本地任务历史</CardTitle>
                    <CardDescription>
                      结果和质检信息保存在当前电脑，服务重启后仍可查看和下载
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="grid gap-s-3 sm:grid-cols-2 xl:grid-cols-4">
                      {history.map((job) => {
                        const coverUrl = job.output_urls[0] ?? job.source_url;
                        return (
                          <article
                            key={job.job_id}
                            className="overflow-hidden rounded-std border border-border-subtle bg-surface-02"
                          >
                            <div className="flex aspect-square items-center justify-center bg-surface-03 p-s-2">
                              {coverUrl ? (
                                <img
                                  src={coverUrl}
                                  alt="历史生成任务预览"
                                  className="h-full w-full object-contain"
                                />
                              ) : (
                                <ImagePlus className="h-6 w-6 text-ink-faint" aria-hidden="true" />
                              )}
                            </div>
                            <div className="space-y-s-2 border-t border-border-subtle p-s-3">
                              <div className="flex items-center justify-between gap-s-2">
                                <span className="text-xs text-ink-muted">
                                  {formatHistoryDate(job.created_at)}
                                </span>
                                <Badge variant="secondary">
                                  {job.status === 'succeeded' || job.status === 'ready'
                                    ? `${job.output_urls.length} 张`
                                    : '未完成'}
                                </Badge>
                              </div>
                              <div className="flex items-center justify-between gap-s-2">
                                <span className="font-mono text-xs text-ink-secondary">
                                  {job.quality_scores[0]?.overall ?? '--'} 分
                                </span>
                                <div className="flex items-center gap-1">
                                  {job.source_url ? (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      className="h-7 px-s-2"
                                      disabled={isBusy}
                                      onClick={() => void reuseHistorySource(job)}
                                    >
                                      <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                                      使用原图
                                    </Button>
                                  ) : null}
                                  {job.archive_url ? (
                                    <a
                                      href={job.archive_url}
                                      download
                                      className={cn(
                                        buttonVariants({ variant: 'ghost', size: 'sm' }),
                                        'h-7 px-s-2'
                                      )}
                                    >
                                      <Download aria-hidden="true" className="h-3.5 w-3.5" />
                                      下载
                                    </a>
                                  ) : null}
                                </div>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </CardContent>
                </Card>
              ) : null}
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
