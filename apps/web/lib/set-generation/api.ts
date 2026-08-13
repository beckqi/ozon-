export interface SetAnalysisResult {
  productName: string;
  brand: string;
  category: string;
  brandColor: string;
  sellingPoints: string[];
  evidence: string[];
  referenceViews: Array<{
    index: number;
    view: string;
    confidence: number;
    visibleFeatures: string[];
  }>;
  copySuggestions: Record<string, CopySuggestion>;
  recommendedStyleId: string;
  recommendedStyleReason: string;
}

export interface SetStyleOption {
  id: string;
  label: string;
  description: string;
  direction: string;
}

export interface CopySuggestion {
  headline: string;
  subtitle: string;
  headlineZh: string;
  subtitleZh: string;
}

export interface CopyPlanItem {
  id: string;
  title: string;
  description: string;
}

export interface SetJobOutputInput {
  id: string;
  title: string;
  prompt: string;
  aspect_ratio: SetAspectRatio;
  headline: string;
  subtitle: string;
  reference_indices?: number[];
  camera_record?: Record<string, unknown>;
}

export type SetReferencePurpose =
  | 'anchor'
  | 'front'
  | 'back'
  | 'side'
  | 'overall'
  | 'detail'
  | 'material'
  | 'package'
  | 'accessory'
  | 'scene'
  | 'dimension'
  | 'other';

export interface SetReferenceMeta {
  filename: string;
  purpose: SetReferencePurpose;
}

export type SetOutputResolution = '1K' | '2K' | '4K';
export type SetMarketplace = 'pinduoduo' | 'ozon';
export type SetAspectRatio = '1:1' | '2:3' | '3:4' | '9:16';

export interface SetJobOutput {
  id: string;
  title: string;
  aspect_ratio: SetAspectRatio;
  prompt: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  image_url: string | null;
  error: string | null;
  failure_category?: 'api' | 'reference' | 'copy' | 'consistency' | 'quality' | 'unknown' | null;
  attempts: number;
  qa_decision: 'pass' | 'review' | 'regenerate' | null;
  product_consistency: number | null;
  text_accuracy: number | null;
  style_consistency: number | null;
  qa_issues: string[];
  qa_error: string | null;
  reference_indices: number[];
  reference_purposes: string[];
  camera_record: Record<string, unknown>;
}

export interface SetJobSnapshot {
  job_id: string;
  mode: 'main' | 'detail';
  platform: SetMarketplace;
  status: 'queued' | 'running' | 'paused' | 'succeeded' | 'partial' | 'failed';
  progress: number;
  reference_count: number;
  outputs: SetJobOutput[];
  created_at: string;
  archive_url: string | null;
  error: string | null;
}

const baseUrl = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://127.0.0.1:8000';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function inferredValue(value: unknown): unknown {
  const record = asRecord(value);
  return 'value' in record ? record.value : value;
}

function textValue(value: unknown): string {
  const raw = inferredValue(value);
  return typeof raw === 'string' ? raw.trim() : '';
}

function sellingPointTitle(value: unknown): string {
  const raw = inferredValue(value);
  if (typeof raw === 'string') return raw.trim();
  const record = asRecord(raw);
  for (const key of ['title', 'name', 'description', 'evidence']) {
    const candidate = record[key];
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return '';
}

async function readJson(response: Response, label: string): Promise<unknown> {
  if (response.ok) return response.json();
  let detail = `${response.status}`;
  try {
    const body = asRecord(await response.json());
    if (typeof body.detail === 'string') detail = body.detail;
  } catch {
    // Preserve the HTTP status for non-JSON upstream errors.
  }
  throw new Error(`${label}：${detail}`);
}

export async function analyzeProductImages(
  files: File[],
  mimoApiKey: string,
  description: string,
  copyPlan: CopyPlanItem[],
  platform: SetMarketplace = 'pinduoduo',
  ozonProductRecognitionDeepThinking = false,
  ozonRussianCopyDeepThinking = false,
  styleOptions: SetStyleOption[] = []
): Promise<SetAnalysisResult> {
  const form = new FormData();
  for (const file of files) form.append('images', file, file.name);
  form.append('mimo_api_key', mimoApiKey);
  form.append('description', description);
  form.append('copy_plan_json', JSON.stringify(copyPlan));
  form.append('style_options_json', JSON.stringify(styleOptions));
  form.append('platform', platform);
  form.append(
    'ozon_product_recognition_deep_thinking',
    String(ozonProductRecognitionDeepThinking)
  );
  form.append('ozon_russian_copy_deep_thinking', String(ozonRussianCopyDeepThinking));
  const response = await fetch(`${baseUrl}/api/set-generation/analyze`, {
    method: 'POST',
    body: form,
  });
  const record = asRecord(await readJson(response, 'MiMo 产品识别失败'));
  const points = Array.isArray(record.selling_points)
    ? record.selling_points.map(sellingPointTitle).filter(Boolean)
    : [];
  const evidence = Array.isArray(record.evidence)
    ? record.evidence.map(textValue).filter(Boolean)
    : [];
  const rawCopies = asRecord(record.copy_suggestions);
  const referenceViews = Array.isArray(record.reference_views)
    ? record.reference_views.map((value) => {
        const view = asRecord(value);
        return {
          index: Number(view.index) || 0,
          view: textValue(view.view) || 'unknown',
          confidence: Number(view.confidence) || 0,
          visibleFeatures: Array.isArray(view.visible_features)
            ? view.visible_features.map(textValue).filter(Boolean)
            : [],
        };
      }).filter((item) => item.index > 0)
    : [];
  const copySuggestions: Record<string, CopySuggestion> = {};
  for (const [id, value] of Object.entries(rawCopies)) {
    const copy = asRecord(value);
    const headline = textValue(copy.headline);
    const subtitle = textValue(copy.subtitle);
    if (headline && subtitle) {
      copySuggestions[id] = {
        headline,
        subtitle,
        headlineZh: textValue(copy.headline_zh),
        subtitleZh: textValue(copy.subtitle_zh),
      };
    }
  }

  return {
    productName: textValue(record.product_name),
    brand: textValue(record.brand),
    category: textValue(record.category),
    brandColor: textValue(record.brand_color),
    sellingPoints: Array.from(new Set(points)).slice(0, 8),
    evidence: evidence.slice(0, 8),
    referenceViews,
    copySuggestions,
    recommendedStyleId: textValue(record.recommended_style_id),
    recommendedStyleReason: textValue(record.recommended_style_reason),
  };
}

export async function createSetJob(input: {
  files: File[];
  apiKey: string;
  mimoApiKey: string;
  mode: 'main' | 'detail';
  platform: SetMarketplace;
  resolution: SetOutputResolution;
  outputs: SetJobOutputInput[];
  referenceMeta?: SetReferenceMeta[];
}): Promise<SetJobSnapshot> {
  const form = new FormData();
  for (const file of input.files) form.append('images', file, file.name);
  form.append('api_key', input.apiKey);
  form.append('mimo_api_key', input.mimoApiKey);
  form.append('mode', input.mode);
  form.append('platform', input.platform);
  form.append('outputs_json', JSON.stringify(input.outputs));
  if (input.referenceMeta?.length) {
    form.append('reference_meta_json', JSON.stringify(input.referenceMeta));
  }
  form.append('resolution', input.resolution);
  form.append('quality', 'high');
  const response = await fetch(`${baseUrl}/api/set-generation/jobs`, {
    method: 'POST',
    body: form,
  });
  return (await readJson(response, '创建套图任务失败')) as SetJobSnapshot;
}

export async function fetchSetJob(jobId: string): Promise<SetJobSnapshot> {
  const response = await fetch(`${baseUrl}/api/set-generation/jobs/${encodeURIComponent(jobId)}`, {
    cache: 'no-store',
  });
  return (await readJson(response, '读取套图任务失败')) as SetJobSnapshot;
}

export async function retrySetOutput(input: {
  jobId: string;
  outputId: string;
  apiKey: string;
  mimoApiKey: string;
}): Promise<SetJobSnapshot> {
  const form = new FormData();
  form.append('api_key', input.apiKey);
  form.append('mimo_api_key', input.mimoApiKey);
  const response = await fetch(
    `${baseUrl}/api/set-generation/jobs/${encodeURIComponent(input.jobId)}/outputs/${encodeURIComponent(input.outputId)}/retry`,
    { method: 'POST', body: form }
  );
  return (await readJson(response, '重试生成失败')) as SetJobSnapshot;
}

export function resolveSetOutputUrl(url: string | null): string | null {
  if (!url) return null;
  return url.startsWith('/api/') ? `${baseUrl}${url}` : url;
}

export function resolveSetArchiveUrl(url: string | null): string | null {
  if (!url) return null;
  return url.startsWith('/api/') ? `${baseUrl}${url}` : url;
}
