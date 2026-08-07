export type MvpJobStatus = 'queued' | 'pending' | 'running' | 'succeeded' | 'ready' | 'failed';
export type MvpTextMode = 'template' | 'ai';
export type MvpTextTemplate = 'auto' | 'bestseller' | 'minimal' | 'original';
export type MvpTextPosition = 'auto' | 'top-left' | 'top-center' | 'bottom-left';
export type MvpStyleId =
  | 'smart-auto'
  | 'white-background'
  | 'clean-studio'
  | 'premium-minimal'
  | 'premium-color'
  | 'dark-luxury'
  | 'lifestyle'
  | 'natural-fresh'
  | 'flat-lay'
  | 'material-macro'
  | 'bundle-display'
  | 'multi-angle'
  | 'promotion'
  | 'seasonal'
  | 'creative-floating'
  | 'tech-futuristic'
  | 'food-appetite'
  | 'beauty-luxury'
  | 'playful'
  | 'model-showcase'
  | 'ugc-authentic'
  | 'before-after';

export type MvpJobStage =
  | 'upload'
  | 'ocr'
  | 'segment'
  | 'generate'
  | 'compose'
  | 'quality'
  | 'complete';

export interface MvpGenerateInput {
  image: File;
  apiKey: string;
  prompt: string;
  style: MvpStyleId;
  angle: 'original' | 'slight-left' | 'slight-right' | 'top-down';
  fidelity: 'strict' | 'balanced' | 'creative';
  resolution?: '1K' | '2K' | '4K';
  quality?: 'low' | 'medium' | 'high';
  count: number;
  autoRetry?: boolean;
  textMode: MvpTextMode;
  textTemplate: MvpTextTemplate;
  textPosition: MvpTextPosition;
  textScale: number;
  textAccentColor: string;
  textPanelOpacity: number;
  aiTextRetry: boolean;
  ocrTexts?: string[];
}

export interface MvpOcrSnapshot {
  status: 'pending' | 'ready' | 'empty' | 'unavailable';
  texts: string[];
  confirmed: boolean;
  detectedCategory: string;
  styleRecommendations: MvpStyleRecommendation[];
}

export interface MvpStyleRecommendation {
  style: Exclude<MvpStyleId, 'smart-auto'>;
  label: string;
  reason: string;
}

export interface MvpQualityScore {
  index: number;
  overall: number;
  product_similarity: number;
  color_consistency: number;
  visual_change: number;
  text_accuracy: number | null;
  decision: 'pass' | 'review' | 'replace';
  notes: string[];
}

export interface MvpJobSnapshot {
  job_id: string;
  status: MvpJobStatus;
  progress: number;
  stage: MvpJobStage;
  source_url: string | null;
  output_url: string | null;
  output_urls: string[];
  count: number;
  ocr: MvpOcrSnapshot;
  quality_scores: MvpQualityScore[];
  identity_lock: boolean;
  identity_lock_mode: 'prompt' | 'pixel';
  identity_lock_coverage: number | null;
  mask_url: string | null;
  text_rendered: boolean;
  auto_retry: boolean;
  retry_count: number;
  text_mode: MvpTextMode;
  text_template: MvpTextTemplate;
  text_position: MvpTextPosition;
  text_scale: number;
  text_accent_color: string;
  text_panel_opacity: number;
  ai_text_retry: boolean;
  text_retry_count: number;
  can_rerender_text: boolean;
  archive_url: string | null;
  created_at: string;
  error: string | null;
}

interface MvpJobCreated {
  job_id: string;
  status: MvpJobStatus;
}

const baseUrl = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8000';

const STAGE_ALIASES: Record<string, MvpJobStage> = {
  upload: 'upload',
  uploaded: 'upload',
  preparing: 'ocr',
  analyze: 'ocr',
  analysing: 'ocr',
  analyzing: 'ocr',
  ocr: 'ocr',
  extract: 'ocr',
  mask: 'segment',
  masking: 'segment',
  segment: 'segment',
  segmentation: 'segment',
  generate: 'generate',
  generating: 'generate',
  image_generation: 'generate',
  render: 'compose',
  rendering: 'compose',
  compose: 'compose',
  compositing: 'compose',
  qa: 'quality',
  quality: 'quality',
  quality_check: 'quality',
  saving: 'quality',
  failed: 'quality',
  complete: 'complete',
  completed: 'complete',
  done: 'complete',
};

const STAGE_PROGRESS: Record<MvpJobStage, number> = {
  upload: 6,
  ocr: 18,
  segment: 34,
  generate: 58,
  compose: 78,
  quality: 92,
  complete: 100,
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function normalizeStatus(value: unknown): MvpJobStatus {
  if (
    value === 'succeeded' ||
    value === 'success' ||
    value === 'complete' ||
    value === 'completed'
  ) {
    return 'succeeded';
  }
  if (value === 'ready') return 'ready';
  if (value === 'failed' || value === 'error') return 'failed';
  if (value === 'running' || value === 'processing') return 'running';
  if (value === 'pending') return 'pending';
  return 'queued';
}

function normalizeStage(value: unknown, status: MvpJobStatus): MvpJobStage {
  if (status === 'succeeded' || status === 'ready') return 'complete';
  const key =
    asString(value)
      ?.toLowerCase()
      .replace(/[\s-]+/g, '_') ?? '';
  return STAGE_ALIASES[key] ?? 'upload';
}

function normalizeProgress(value: unknown, stage: MvpJobStage, status: MvpJobStatus): number {
  if (status === 'succeeded' || status === 'ready') return 100;
  if (typeof value !== 'number' || !Number.isFinite(value)) return STAGE_PROGRESS[stage];
  return Math.max(0, Math.min(100, Math.round(value)));
}

function resolveImageUrl(value: unknown): string | null {
  const url = asString(value);
  if (!url) return null;
  if (url.startsWith('/api/')) return `${baseUrl}${url}`;
  return url;
}

function resolveImageUrls(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(resolveImageUrl).filter((url): url is string => Boolean(url));
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(100, Math.round(value)))
    : fallback;
}

function normalizeOcr(value: unknown): MvpOcrSnapshot {
  const record = asRecord(value);
  const rawStatus = asString(record.status);
  const status =
    rawStatus === 'ready' || rawStatus === 'empty' || rawStatus === 'unavailable'
      ? rawStatus
      : 'pending';
  const texts = Array.isArray(record.texts)
    ? record.texts.filter(
        (item): item is string => typeof item === 'string' && Boolean(item.trim())
      )
    : [];
  const styleRecommendations = Array.isArray(record.style_recommendations)
    ? record.style_recommendations.flatMap((item) => {
        const recommendation = asRecord(item);
        const style = asString(recommendation.style) as MvpStyleRecommendation['style'] | null;
        const label = asString(recommendation.label);
        const reason = asString(recommendation.reason);
        return style && label && reason ? [{ style, label, reason }] : [];
      })
    : [];
  return {
    status,
    texts,
    confirmed: record.confirmed === true,
    detectedCategory: asString(record.detected_category) ?? '通用商品',
    styleRecommendations,
  };
}

function normalizeQualityScores(value: unknown): MvpQualityScore[] {
  if (!Array.isArray(value)) return [];
  return value.map((item, position) => {
    const record = asRecord(item);
    const rawDecision = asString(record.decision);
    const decision = rawDecision === 'pass' || rawDecision === 'replace' ? rawDecision : 'review';
    return {
      index:
        typeof record.index === 'number' && Number.isFinite(record.index)
          ? Math.max(1, Math.round(record.index))
          : position + 1,
      overall: asNumber(record.overall),
      product_similarity: asNumber(record.product_similarity),
      color_consistency: asNumber(record.color_consistency),
      visual_change: asNumber(record.visual_change),
      text_accuracy:
        typeof record.text_accuracy === 'number' && Number.isFinite(record.text_accuracy)
          ? asNumber(record.text_accuracy)
          : null,
      decision,
      notes: Array.isArray(record.notes)
        ? record.notes.filter(
            (note): note is string => typeof note === 'string' && Boolean(note.trim())
          )
        : [],
    };
  });
}

async function readJsonOrThrow(response: Response, label: string): Promise<unknown> {
  if (response.ok) return response.json();

  let detail = `${response.status}`;
  try {
    const body = asRecord(await response.json());
    detail = asString(body.detail) ?? asString(body.message) ?? asString(body.error) ?? detail;
  } catch {
    // Keep the HTTP status when the response is not JSON.
  }
  throw new Error(`${label}: ${detail}`);
}

export async function createMvpJob(
  input: MvpGenerateInput,
  signal?: AbortSignal
): Promise<MvpJobCreated> {
  const form = new FormData();
  form.append('image', input.image, input.image.name);
  form.append('api_key', input.apiKey);
  form.append('prompt', input.prompt);
  form.append('style', input.style);
  form.append('angle', input.angle);
  form.append('fidelity', input.fidelity);
  form.append('resolution', input.resolution ?? '2K');
  form.append('quality', input.quality ?? 'medium');
  form.append('count', String(Math.max(1, Math.min(10, Math.round(input.count)))));
  form.append('auto_retry', input.autoRetry ? 'true' : 'false');
  form.append('text_mode', input.textMode);
  form.append('text_template', input.textTemplate);
  form.append('text_position', input.textPosition);
  form.append('text_scale', String(Math.max(70, Math.min(140, Math.round(input.textScale)))));
  form.append('text_accent_color', input.textAccentColor);
  form.append(
    'text_panel_opacity',
    String(Math.max(0, Math.min(100, Math.round(input.textPanelOpacity))))
  );
  form.append('ai_text_retry', input.aiTextRetry ? 'true' : 'false');
  if (input.ocrTexts !== undefined) {
    form.append('ocr_texts_json', JSON.stringify(input.ocrTexts));
  }

  const response = await fetch(`${baseUrl}/api/mvp/generate`, {
    method: 'POST',
    body: form,
    signal,
  });
  const body = asRecord(await readJsonOrThrow(response, '创建试洗任务失败'));
  const jobId = asString(body.job_id);
  if (!jobId) throw new Error('创建试洗任务失败：服务端未返回 job_id');

  return {
    job_id: jobId,
    status: normalizeStatus(body.status),
  };
}

export async function analyzeMvpImage(image: File, signal?: AbortSignal): Promise<MvpOcrSnapshot> {
  const form = new FormData();
  form.append('image', image, image.name);
  const response = await fetch(`${baseUrl}/api/mvp/analyze`, {
    method: 'POST',
    body: form,
    signal,
  });
  const body = await readJsonOrThrow(response, '识别图片文字失败');
  return normalizeOcr(body);
}

export async function fetchMvpJob(jobId: string, signal?: AbortSignal): Promise<MvpJobSnapshot> {
  const response = await fetch(`${baseUrl}/api/mvp/jobs/${encodeURIComponent(jobId)}`, {
    cache: 'no-store',
    signal,
  });
  const body = await readJsonOrThrow(response, '读取试洗进度失败');
  return normalizeMvpJob(body, jobId);
}

function normalizeMvpJob(value: unknown, fallbackId = ''): MvpJobSnapshot {
  const body = asRecord(value);
  const status = normalizeStatus(body.status);
  const stage = normalizeStage(body.stage, status);
  const outputUrls = resolveImageUrls(body.output_urls);
  const outputUrl = resolveImageUrl(body.output_url) ?? outputUrls[0] ?? null;

  return {
    job_id: asString(body.job_id) ?? fallbackId,
    status,
    progress: normalizeProgress(body.progress, stage, status),
    stage,
    source_url: resolveImageUrl(body.source_url),
    output_url: outputUrl,
    output_urls: outputUrls.length > 0 ? outputUrls : outputUrl ? [outputUrl] : [],
    count:
      typeof body.count === 'number' && Number.isFinite(body.count)
        ? Math.max(1, Math.min(10, Math.round(body.count)))
        : 1,
    ocr: normalizeOcr(body.ocr),
    quality_scores: normalizeQualityScores(body.quality_scores),
    identity_lock: body.identity_lock === true,
    identity_lock_mode: body.identity_lock_mode === 'pixel' ? 'pixel' : 'prompt',
    identity_lock_coverage:
      typeof body.identity_lock_coverage === 'number' &&
      Number.isFinite(body.identity_lock_coverage)
        ? Math.max(0, Math.min(1, body.identity_lock_coverage))
        : null,
    mask_url: resolveImageUrl(body.mask_url),
    text_rendered: body.text_rendered === true,
    auto_retry: body.auto_retry === true,
    retry_count:
      typeof body.retry_count === 'number' && Number.isFinite(body.retry_count)
        ? Math.max(0, Math.round(body.retry_count))
        : 0,
    text_mode: body.text_mode === 'ai' ? 'ai' : 'template',
    text_template:
      body.text_template === 'bestseller' ||
      body.text_template === 'minimal' ||
      body.text_template === 'original'
        ? body.text_template
        : 'auto',
    text_position:
      body.text_position === 'top-left' ||
      body.text_position === 'top-center' ||
      body.text_position === 'bottom-left'
        ? body.text_position
        : 'auto',
    text_scale:
      typeof body.text_scale === 'number' && Number.isFinite(body.text_scale)
        ? Math.max(70, Math.min(140, Math.round(body.text_scale)))
        : 100,
    text_accent_color: asString(body.text_accent_color) ?? '#e5483f',
    text_panel_opacity:
      typeof body.text_panel_opacity === 'number' && Number.isFinite(body.text_panel_opacity)
        ? Math.max(0, Math.min(100, Math.round(body.text_panel_opacity)))
        : 82,
    ai_text_retry: body.ai_text_retry !== false,
    text_retry_count:
      typeof body.text_retry_count === 'number' && Number.isFinite(body.text_retry_count)
        ? Math.max(0, Math.round(body.text_retry_count))
        : 0,
    can_rerender_text: body.can_rerender_text === true,
    archive_url: resolveImageUrl(body.archive_url),
    created_at: asString(body.created_at) ?? '',
    error: asString(body.error) ?? asString(body.error_message),
  };
}

export interface MvpRerenderTextInput {
  texts: string[];
  template: MvpTextTemplate;
  position: MvpTextPosition;
  scale: number;
  accentColor: string;
  panelOpacity: number;
}

export async function rerenderMvpText(
  jobId: string,
  input: MvpRerenderTextInput,
  signal?: AbortSignal
): Promise<MvpJobSnapshot> {
  const response = await fetch(
    `${baseUrl}/api/mvp/jobs/${encodeURIComponent(jobId)}/rerender-text`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        texts: input.texts,
        template: input.template,
        position: input.position,
        scale: input.scale,
        accent_color: input.accentColor,
        panel_opacity: input.panelOpacity,
      }),
      signal,
    }
  );
  return normalizeMvpJob(await readJsonOrThrow(response, '重新排版失败'), jobId);
}

export async function fetchMvpJobs(limit = 12, signal?: AbortSignal): Promise<MvpJobSnapshot[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.round(limit)));
  const response = await fetch(`${baseUrl}/api/mvp/jobs?limit=${safeLimit}`, {
    cache: 'no-store',
    signal,
  });
  const body = await readJsonOrThrow(response, '读取历史任务失败');
  if (!Array.isArray(body)) return [];
  return body.map((item) => normalizeMvpJob(item));
}

export function isMvpJobTerminal(status: MvpJobStatus): boolean {
  return status === 'succeeded' || status === 'ready' || status === 'failed';
}
