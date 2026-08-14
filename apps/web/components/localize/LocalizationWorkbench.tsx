"use client";

import {
	ArrowRight,
	Check,
	ChevronDown,
	Crop,
	FileImage,
	ImagePlus,
	Languages,
	LayoutTemplate,
	LoaderCircle,
	Maximize2,
	PencilLine,
	Plus,
	Sparkles,
	Trash2,
	UploadCloud,
	WandSparkles,
	X,
} from "lucide-react";
import * as React from "react";

import { Sidebar } from "@/components/shell/sidebar";
import { Topbar } from "@/components/shell/topbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { readApiCredentials } from "@/lib/api-credentials";
import { cn } from "@/lib/utils";

type WorkMode = "translate" | "outpaint";
type TargetLanguage = "en" | "ru";
type AspectRatio = "original" | "1:1" | "4:5" | "3:4" | "9:16" | "16:9";
type Anchor = "center" | "top" | "bottom" | "left" | "right";
type ItemStatus =
	| "ocr-loading"
	| "ocr-ready"
	| "translated"
	| "generating"
	| "ready";

type UploadItem = {
	id: string;
	file: File;
	url: string;
	ocr: string[];
	translation: string[];
	status: ItemStatus;
	sourceImageRef?: string;
	ocrError?: string;
	generationJobId?: string;
	generatedUrl?: string;
	generationError?: string;
};

const ACCEPTED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

const RATIOS: ReadonlyArray<{
	value: AspectRatio;
	label: string;
	css: string;
}> = [
	{ value: "original", label: "原比例", css: "aspect-square" },
	{ value: "1:1", label: "1:1", css: "aspect-square" },
	{ value: "4:5", label: "4:5", css: "aspect-[4/5]" },
	{ value: "3:4", label: "3:4", css: "aspect-[3/4]" },
	{ value: "9:16", label: "9:16", css: "aspect-[9/16]" },
	{ value: "16:9", label: "16:9", css: "aspect-video" },
];

const ANCHORS: ReadonlyArray<{ value: Anchor; label: string }> = [
	{ value: "center", label: "居中" },
	{ value: "top", label: "靠上" },
	{ value: "bottom", label: "靠下" },
	{ value: "left", label: "靠左" },
	{ value: "right", label: "靠右" },
];

// Go through Next's /api rewrite so the workspace-login cookie is forwarded to
// the backend. Calling port 8000 directly loses the host-only browser cookie.
const apiBase = "";
const GENERATION_POLL_INTERVAL_MS = 1600;

const statusLabel: Record<ItemStatus, string> = {
	"ocr-loading": "识别中",
	"ocr-ready": "待确认",
	translated: "已翻译",
	generating: "生成中",
	ready: "已完成",
};

function StatusBadge({ status }: { status: ItemStatus }) {
	const complete = status === "ready";
	const busy = status === "generating" || status === "ocr-loading";
	return (
		<Badge
			variant="secondary"
			className={cn(
				"shrink-0",
				complete && "border-success/30 bg-success/10 text-success",
				busy && "border-accent/30 bg-accent-wash text-accent",
			)}
		>
			{busy ? (
				<LoaderCircle
					aria-hidden="true"
					className="mr-1 h-3 w-3 animate-spin"
				/>
			) : null}
			{statusLabel[status]}
		</Badge>
	);
}

function SegmentedOption<T extends string>({
	value,
	selected,
	label,
	onSelect,
}: {
	value: T;
	selected: boolean;
	label: string;
	onSelect: (value: T) => void;
}) {
	return (
		<button
			type="button"
			aria-pressed={selected}
			onClick={() => onSelect(value)}
			className={cn(
				"rounded-input border px-s-3 py-s-2 text-xs font-medium transition-colors",
				selected
					? "border-accent bg-accent-wash text-accent"
					: "border-border-subtle bg-surface-02 text-ink-muted hover:border-border-strong hover:text-ink-primary",
			)}
		>
			{label}
		</button>
	);
}

export function LocalizationWorkbench() {
	const [mode, setMode] = React.useState<WorkMode>("translate");
	const [items, setItems] = React.useState<UploadItem[]>([]);
	const [targetLanguage, setTargetLanguage] =
		React.useState<TargetLanguage>("en");
	const [ratio, setRatio] = React.useState<AspectRatio>("3:4");
	const [outpaintEnabled, setOutpaintEnabled] = React.useState(true);
	const [anchor, setAnchor] = React.useState<Anchor>("center");
	const [adaptLongCopy, setAdaptLongCopy] = React.useState(true);
	const [isDragging, setIsDragging] = React.useState(false);
	const [error, setError] = React.useState<string | null>(null);
	const [isTranslating, setIsTranslating] = React.useState(false);
	const [isRecognizing, setIsRecognizing] = React.useState(false);
	const [isProofreadOpen, setIsProofreadOpen] = React.useState(false);
	const [isEditorOpen, setIsEditorOpen] = React.useState(false);
	const [editingItemId, setEditingItemId] = React.useState<string | null>(null);
	const urlsRef = React.useRef<string[]>([]);

	React.useEffect(
		() => () => {
			for (const url of urlsRef.current) URL.revokeObjectURL(url);
		},
		[],
	);

	const visibleRatios =
		mode === "translate" && !outpaintEnabled
			? RATIOS.slice(0, 1)
			: RATIOS.slice(1);
	const activeRatio =
		outpaintEnabled || mode === "outpaint" ? ratio : "original";
	const ratioCss =
		RATIOS.find((option) => option.value === activeRatio)?.css ??
		"aspect-square";

	const addFiles = React.useCallback((files: FileList | File[]) => {
		const next: UploadItem[] = [];
		let nextError: string | null = null;
		for (const file of Array.from(files)) {
			if (!ACCEPTED_TYPES.has(file.type)) {
				nextError = "仅支持 JPG、PNG、WebP 图片。";
				continue;
			}
			if (file.size > MAX_IMAGE_BYTES) {
				nextError = `${file.name} 超过 15 MB。`;
				continue;
			}
			const url = URL.createObjectURL(file);
			urlsRef.current.push(url);
			next.push({
				id: `${file.name}-${file.lastModified}-${crypto.randomUUID()}`,
				file,
				url,
				ocr: [],
				translation: [],
				status: "ocr-ready",
			});
		}
		setError(nextError);
		setItems((current) => [...current, ...next]);
	}, []);

	const removeItem = React.useCallback((id: string) => {
		setItems((current) => {
			const target = current.find((item) => item.id === id);
			if (target) URL.revokeObjectURL(target.url);
			return current.filter((item) => item.id !== id);
		});
	}, []);

	const updateCopy = React.useCallback(
		(id: string, kind: "ocr" | "translation", index: number, value: string) => {
			setItems((current) =>
				current.map((item) => {
					if (item.id !== id) return item;
					const nextCopy = [...item[kind]];
					nextCopy[index] = value;
					return { ...item, [kind]: nextCopy };
				}),
			);
		},
		[],
	);

	const addCopy = React.useCallback((id: string) => {
		setItems((current) =>
			current.map((item) =>
				item.id === id
					? { ...item, ocr: [...item.ocr, ""], translation: [] }
					: item,
			),
		);
	}, []);

	const removeCopy = React.useCallback((id: string, index: number) => {
		setItems((current) =>
			current.map((item) => {
				if (item.id !== id) return item;
				return {
					...item,
					ocr: item.ocr.filter((_, copyIndex) => copyIndex !== index),
					translation: [],
				};
			}),
		);
	}, []);

	const recognizeAll = React.useCallback(
		async (targetIds?: string[]) => {
			const targets = targetIds
				? items.filter((item) => targetIds.includes(item.id))
				: items;
			if (targets.length === 0 || isRecognizing) return;
			setIsRecognizing(true);
			setError(null);
			setItems((current) =>
				current.map((item) =>
					targets.some((target) => target.id === item.id)
						? { ...item, status: "ocr-loading", ocrError: undefined }
						: item,
				),
			);
			const results = await Promise.all(
				targets.map(async (item) => {
					try {
						let sourceImageRef = item.sourceImageRef;
						if (!sourceImageRef) {
							const formData = new FormData();
							formData.set("file", item.file);
							const uploadResponse = await fetch(
								`${apiBase}/api/source-images`,
								{
									method: "POST",
									body: formData,
									credentials: "include",
								},
							);
							if (!uploadResponse.ok) throw new Error("上传到 OCR 服务失败");
							const uploadBody = (await uploadResponse.json()) as {
								source_image_ref?: string;
							};
							if (!uploadBody.source_image_ref)
								throw new Error("OCR 服务未返回图片标识");
							sourceImageRef = uploadBody.source_image_ref;
						}
						const response = await fetch(
							`${apiBase}/api/source-images/${encodeURIComponent(sourceImageRef)}/ocr`,
							{ method: "POST", credentials: "include" },
						);
						if (!response.ok) throw new Error("OCR 识别失败");
						const body = (await response.json()) as {
							available: boolean;
							unavailable_reason?: string;
							boxes: Array<{ text: string }>;
						};
						const ocr = body.boxes
							.map((box) => box.text.trim())
							.filter(Boolean);
						return {
							id: item.id,
							sourceImageRef,
							ocr,
							ocrError:
								ocr.length > 0
									? undefined
									: body.available
										? "未识别到文案，可点击下方手动添加。"
										: `OCR 暂不可用：${body.unavailable_reason ?? "请手动录入文案。"}`,
						};
					} catch (cause) {
						return {
							id: item.id,
							ocr: item.ocr,
							ocrError:
								cause instanceof Error
									? cause.message
									: "OCR 识别失败，请手动录入。",
						};
					}
				}),
			);
			setItems((current) =>
				current.map((item) => {
					const result = results.find((candidate) => candidate.id === item.id);
					return result
						? {
								...item,
								sourceImageRef: result.sourceImageRef ?? item.sourceImageRef,
								ocr: result.ocr,
								translation: [],
								ocrError: result.ocrError,
								status: "ocr-ready",
							}
						: item;
				}),
			);
			setIsRecognizing(false);
		},
		[isRecognizing, items],
	);

	const retryOcr = React.useCallback(
		(itemId?: string) => void recognizeAll(itemId ? [itemId] : undefined),
		[recognizeAll],
	);

	const openProofreading = React.useCallback(() => {
		if (items.length === 0) return;
		setIsProofreadOpen(true);
		void recognizeAll();
	}, [items.length, recognizeAll]);

	const translateAll = React.useCallback(async () => {
		if (items.length === 0 || isTranslating) return;
		const sourceTexts = items.flatMap((item) =>
			item.ocr.map((text) => text.trim()).filter(Boolean),
		);
		if (sourceTexts.length === 0) {
			setError("请先完成 OCR 校对，或手动添加至少一条中文文案。");
			return;
		}
		setIsTranslating(true);
		setError(null);
		try {
			const { mimoApiKey } = readApiCredentials();
			const response = await fetch(`${apiBase}/api/localization/translate`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				credentials: "include",
				body: JSON.stringify({
					texts: sourceTexts,
					target_language: targetLanguage,
					mimo_api_key: mimoApiKey,
				}),
			});
			if (!response.ok) {
				const failedBody = (await response.json().catch(() => null)) as {
					detail?: unknown;
				} | null;
				throw new Error(
					typeof failedBody?.detail === "string"
						? failedBody.detail
						: "翻译服务暂不可用，请稍后重试。",
				);
			}
			const body = (await response.json()) as { translations?: string[] };
			if (
				!body.translations ||
				body.translations.length !== sourceTexts.length
			) {
				throw new Error("翻译结果不完整，请重试。");
			}
			let offset = 0;
			setItems((current) =>
				current.map((item) => {
					const count = item.ocr
						.map((text) => text.trim())
						.filter(Boolean).length;
					const translation =
						body.translations?.slice(offset, offset + count) ?? [];
					offset += count;
					return {
						...item,
						translation,
						status: count > 0 ? "translated" : item.status,
					};
				}),
			);
		} catch (cause) {
			setError(
				cause instanceof Error ? cause.message : "翻译失败，请稍后重试。",
			);
		} finally {
			setIsTranslating(false);
		}
	}, [isTranslating, items, targetLanguage]);

	const generateAll = React.useCallback(() => {
		if (items.length === 0) return;
		const { lingkeApiKey } = readApiCredentials();
		if (!lingkeApiKey.trim()) {
			setError("请先在设置页填写灵客 API Key，才能使用 IMG-2 生图。");
			return;
		}

		const promptFor = (item: UploadItem) => {
			if (mode === "outpaint") {
				return `Outpaint this product image to ${activeRatio}. Keep the product fully unchanged and use the ${anchor} anchor. Extend only the surrounding canvas naturally; do not add, remove, redraw, crop, or alter the product or existing visible text.`;
			}
			const approvedCopy = item.ocr
				.map((source, index) => {
					const translated = item.translation[index]?.trim();
					return translated
						? `Chinese: ${source.trim()}\n${targetLanguage === "en" ? "English" : "Russian"}: ${translated}`
						: "";
				})
				.filter(Boolean)
				.join("\n\n");
			return `Localize this e-commerce product image. Preserve the product, composition, colors, logo, material, arrows, and all non-Chinese visual details. Remove every Chinese text element and redraw the approved ${targetLanguage === "en" ? "English" : "Russian"} copy directly in its original visual position. Do not show Chinese, garbled text, or unrelated copy. ${outpaintEnabled ? `Expand the canvas to ${activeRatio} with the product anchored ${anchor}.` : "Keep the original image size."}\n\nApproved copy:\n${approvedCopy}`;
		};

		const pollJob = async (jobId: string): Promise<string> => {
			for (;;) {
				await new Promise((resolve) =>
					window.setTimeout(resolve, GENERATION_POLL_INTERVAL_MS),
				);
				const response = await fetch(
					`${apiBase}/api/mvp/jobs/${encodeURIComponent(jobId)}`,
					{ credentials: "include", cache: "no-store" },
				);
				const body = (await response.json().catch(() => null)) as {
					status?: string;
					output_url?: string | null;
					output_urls?: string[];
					error_message?: string | null;
					detail?: string;
				} | null;
				if (!response.ok) {
					throw new Error(body?.detail ?? "读取 IMG-2 生图进度失败，请重试。");
				}
				if (body?.status === "failed") {
					throw new Error(body.error_message ?? "IMG-2 生图失败，请稍后重试。");
				}
				if (body?.status === "succeeded" || body?.status === "partial") {
					const outputUrl = body.output_urls?.[0] ?? body.output_url;
					if (!outputUrl) throw new Error("IMG-2 已完成，但没有返回结果图片。");
					return outputUrl;
				}
			}
		};

		void (async () => {
			setError(null);
			setItems((current) =>
				current.map((item) => ({
					...item,
					status: "generating",
					generationError: undefined,
				})),
			);
			await Promise.all(
				items.map(async (item) => {
					try {
						const form = new FormData();
						form.set("image", item.file, item.file.name);
						form.set("api_key", lingkeApiKey.trim());
						form.set("prompt", promptFor(item));
						form.set("style", "smart-auto");
						form.set("angle", "original");
						form.set("fidelity", "strict");
						form.set("resolution", "2K");
						form.set("quality", "medium");
						form.set("count", "1");
						form.set("auto_retry", "true");
						form.set("text_mode", "ai");
						form.set("ai_text_retry", adaptLongCopy ? "true" : "false");
						form.set(
							"ocr_texts_json",
							JSON.stringify(item.translation.filter(Boolean)),
						);
						const response = await fetch(`${apiBase}/api/mvp/generate`, {
							method: "POST",
							body: form,
							credentials: "include",
						});
						const created = (await response.json().catch(() => null)) as {
							job_id?: string;
							detail?: string;
						} | null;
						if (!response.ok || !created?.job_id) {
							throw new Error(
								created?.detail ?? "创建 IMG-2 生图任务失败，请重试。",
							);
						}
						setItems((current) =>
							current.map((candidate) =>
								candidate.id === item.id
									? { ...candidate, generationJobId: created.job_id }
									: candidate,
							),
						);
						const generatedUrl = await pollJob(created.job_id);
						setItems((current) =>
							current.map((candidate) =>
								candidate.id === item.id
									? { ...candidate, status: "ready", generatedUrl }
									: candidate,
							),
						);
					} catch (cause) {
						const message =
							cause instanceof Error
								? cause.message
								: "IMG-2 生图失败，请重试。";
						setItems((current) =>
							current.map((candidate) =>
								candidate.id === item.id
									? {
											...candidate,
											status: mode === "translate" ? "translated" : "ocr-ready",
											generationError: message,
										}
									: candidate,
							),
						);
					}
				}),
			);
		})();
	}, [
		activeRatio,
		adaptLongCopy,
		anchor,
		items,
		mode,
		outpaintEnabled,
		targetLanguage,
	]);

	const openEditor = React.useCallback(
		(itemId?: string) => {
			const item = itemId
				? items.find((candidate) => candidate.id === itemId)
				: items[0];
			if (!item) return;
			setEditingItemId(item.id);
			setIsEditorOpen(true);
		},
		[items],
	);

	const closeEditorToProofreading = React.useCallback(() => {
		setIsEditorOpen(false);
		setIsProofreadOpen(mode === "translate");
	}, [mode]);

	const translatedCount = items.filter(
		(item) => item.status === "translated" || item.status === "ready",
	).length;
	const editingItem = items.find((item) => item.id === editingItemId) ?? null;

	return (
		<div className="grid h-screen grid-cols-[240px_1fr] grid-rows-[64px_1fr] overflow-hidden bg-ink-base">
			<div className="row-span-2">
				<Sidebar />
			</div>
			<div className="col-start-2">
				<Topbar />
			</div>

			<main className="col-start-2 row-start-2 overflow-auto bg-ink-base p-s-6">
				<div className="mx-auto flex max-w-[1580px] flex-col gap-s-5">
					<header className="flex flex-col gap-s-4 border-b border-border-subtle pb-s-5 xl:flex-row xl:items-end xl:justify-between">
						<div>
							<div className="flex items-center gap-s-2">
								<Badge className="border-accent/30 bg-accent-wash text-accent">
									NEW
								</Badge>
								<Badge variant="outline">MiMo 翻译 · IMG-2 生图</Badge>
							</div>
							<h1 className="mt-s-3 font-display text-4xl leading-tight text-ink-primary">
								多语洗图
							</h1>
							<p className="mt-s-2 max-w-3xl text-sm leading-6 text-ink-muted">
								批量识别中文文案，确认翻译后可交给 IMG-2
								一键生成，也可以进入编辑器精细修改。翻译和纯扩图都支持常用画布比例。
							</p>
						</div>
						<div className="inline-flex w-fit rounded-std border border-border-subtle bg-surface-01 p-1">
							<button
								type="button"
								aria-pressed={mode === "translate"}
								onClick={() => setMode("translate")}
								className={cn(
									"flex items-center gap-s-2 rounded-input px-s-4 py-s-2 text-sm transition-colors",
									mode === "translate"
										? "bg-surface-03 text-ink-primary shadow-sm"
										: "text-ink-muted hover:text-ink-primary",
								)}
							>
								<Languages aria-hidden="true" className="h-4 w-4" />
								文案替换
							</button>
							<button
								type="button"
								aria-pressed={mode === "outpaint"}
								onClick={() => {
									setMode("outpaint");
									setOutpaintEnabled(true);
									if (ratio === "original") setRatio("3:4");
								}}
								className={cn(
									"flex items-center gap-s-2 rounded-input px-s-4 py-s-2 text-sm transition-colors",
									mode === "outpaint"
										? "bg-surface-03 text-ink-primary shadow-sm"
										: "text-ink-muted hover:text-ink-primary",
								)}
							>
								<Maximize2 aria-hidden="true" className="h-4 w-4" />
								智能扩图
							</button>
						</div>
					</header>

					<div className="grid min-h-0 gap-s-5">
						<section className="flex min-w-0 flex-col gap-s-4">
							<Card>
								<CardHeader className="pb-s-3">
									<div className="flex items-start justify-between gap-s-3">
										<div>
											<CardTitle>
												{mode === "translate"
													? "上传中文商品图"
													: "上传需要扩展的图片"}
											</CardTitle>
											<CardDescription className="mt-s-1">
												支持多选 JPG、PNG、WebP，单张最大 15 MB
											</CardDescription>
										</div>
										<ImagePlus
											aria-hidden="true"
											className="h-5 w-5 text-accent"
										/>
									</div>
								</CardHeader>
								<CardContent>
									<label
										htmlFor="localize-upload"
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
											addFiles(event.dataTransfer.files);
										}}
										className={cn(
											"flex min-h-40 cursor-pointer flex-col items-center justify-center gap-s-3 rounded-std border border-dashed p-s-5 text-center transition-colors",
											isDragging
												? "border-accent bg-accent-wash"
												: "border-border-strong bg-surface-02 hover:border-accent/60",
										)}
									>
										<span className="flex h-12 w-12 items-center justify-center rounded-pill bg-accent-wash text-accent">
											<UploadCloud aria-hidden="true" className="h-5 w-5" />
										</span>
										<span className="text-sm font-medium text-ink-primary">
											点击选择，或一次拖入多张图片
										</span>
										<span className="text-xs text-ink-muted">
											{mode === "translate"
												? "上传后会在右侧逐张显示 OCR 文案"
												: "独立扩图不会触发 OCR 和翻译"}
										</span>
										<input
											id="localize-upload"
											type="file"
											multiple
											accept="image/jpeg,image/png,image/webp"
											className="sr-only"
											onChange={(event) => {
												if (event.currentTarget.files)
													addFiles(event.currentTarget.files);
												event.currentTarget.value = "";
											}}
										/>
									</label>
									{error ? (
										<p className="mt-s-2 text-xs text-danger">{error}</p>
									) : null}
								</CardContent>
							</Card>

							<Card>
								<CardHeader className="pb-s-3">
									<div className="flex items-start justify-between gap-s-3">
										<div>
											<CardTitle>
												{mode === "translate" ? "输出与扩图设置" : "扩图设置"}
											</CardTitle>
											<CardDescription className="mt-s-1">
												每批图片共享一套比例和主体位置，可生成后再进入编辑器微调
											</CardDescription>
										</div>
										<Crop aria-hidden="true" className="h-5 w-5 text-accent" />
									</div>
								</CardHeader>
								<CardContent className="grid gap-s-5 lg:grid-cols-2">
									{mode === "translate" ? (
										<div>
											<p className="mb-s-2 text-xs font-medium text-ink-secondary">
												目标语言
											</p>
											<div className="grid grid-cols-2 gap-s-2">
												<SegmentedOption
													value="en"
													selected={targetLanguage === "en"}
													label="English"
													onSelect={setTargetLanguage}
												/>
												<SegmentedOption
													value="ru"
													selected={targetLanguage === "ru"}
													label="Русский"
													onSelect={setTargetLanguage}
												/>
											</div>
											<label className="mt-s-4 flex cursor-pointer items-center justify-between gap-s-3 rounded-input border border-border-subtle bg-surface-02 p-s-3">
												<span>
													<span className="block text-sm font-medium text-ink-primary">
														翻译时同时扩图
													</span>
													<span className="mt-1 block text-xs text-ink-muted">
														关闭后保持原图尺寸
													</span>
												</span>
												<input
													type="checkbox"
													checked={outpaintEnabled}
													onChange={(event) => {
														const enabled = event.currentTarget.checked;
														setOutpaintEnabled(enabled);
														if (enabled && ratio === "original")
															setRatio("3:4");
													}}
													className="h-4 w-4 accent-[var(--accent)]"
												/>
											</label>
										</div>
									) : (
										<div className="rounded-std border border-accent/25 bg-accent-wash p-s-4">
											<div className="flex items-center gap-s-2 text-sm font-medium text-ink-primary">
												<Maximize2
													aria-hidden="true"
													className="h-4 w-4 text-accent"
												/>
												纯扩图模式
											</div>
											<p className="mt-s-2 text-xs leading-5 text-ink-muted">
												不识别、不翻译、不替换任何文字，只由 IMG-2
												按选定比例补全画面。
											</p>
										</div>
									)}

									<div>
										<p className="mb-s-2 text-xs font-medium text-ink-secondary">
											{mode === "translate" && !outpaintEnabled
												? "画布比例"
												: "扩图比例"}
										</p>
										<div className="flex flex-wrap gap-s-2">
											{visibleRatios.map((option) => (
												<SegmentedOption
													key={option.value}
													value={option.value}
													selected={activeRatio === option.value}
													label={option.label}
													onSelect={setRatio}
												/>
											))}
										</div>
										{(outpaintEnabled || mode === "outpaint") && (
											<>
												<p className="mb-s-2 mt-s-4 text-xs font-medium text-ink-secondary">
													主体锚点
												</p>
												<div className="flex flex-wrap gap-s-2">
													{ANCHORS.map((option) => (
														<SegmentedOption
															key={option.value}
															value={option.value}
															selected={anchor === option.value}
															label={option.label}
															onSelect={setAnchor}
														/>
													))}
												</div>
											</>
										)}
									</div>
								</CardContent>
							</Card>

							{mode === "translate" ? (
								<Button
									type="button"
									size="lg"
									className="self-start"
									disabled={items.length === 0}
									onClick={openProofreading}
								>
									<Languages aria-hidden="true" className="h-4 w-4" />
									开始文案校对
								</Button>
							) : null}

							<Card>
								<CardHeader className="pb-s-3">
									<div className="flex items-center justify-between gap-s-3">
										<div>
											<CardTitle>批量预览</CardTitle>
											<CardDescription className="mt-s-1">
												{items.length > 0
													? `${items.length} 张图片 · 输出 ${activeRatio}`
													: "上传后在这里检查构图与状态"}
											</CardDescription>
										</div>
										{items.length > 0 ? (
											<Button
												type="button"
												variant="ghost"
												size="sm"
												onClick={() => {
													for (const item of items)
														URL.revokeObjectURL(item.url);
													setItems([]);
												}}
											>
												<Trash2 aria-hidden="true" className="h-4 w-4" />
												清空
											</Button>
										) : null}
									</div>
								</CardHeader>
								<CardContent>
									{items.length === 0 ? (
										<div className="flex min-h-56 flex-col items-center justify-center gap-s-3 rounded-std border border-border-subtle bg-surface-02 text-center">
											<FileImage
												aria-hidden="true"
												className="h-8 w-8 text-ink-faint"
											/>
											<p className="text-sm text-ink-muted">还没有待处理图片</p>
										</div>
									) : (
										<div className="grid gap-s-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
											{items.map((item, index) => (
												<figure
													key={item.id}
													className="overflow-hidden rounded-std border border-border-subtle bg-surface-02"
												>
													<div className="flex items-center justify-between border-b border-border-subtle px-s-3 py-s-2">
														<span className="min-w-0 truncate text-xs text-ink-secondary">
															{index + 1}. {item.file.name}
														</span>
														<button
															type="button"
															onClick={() => removeItem(item.id)}
															aria-label={`移除 ${item.file.name}`}
															className="ml-s-2 text-ink-muted hover:text-danger"
														>
															<X aria-hidden="true" className="h-3.5 w-3.5" />
														</button>
													</div>
													<div className="flex min-h-52 items-center justify-center bg-surface-03 p-s-3">
														<div
															className={cn(
																"relative max-h-64 w-auto max-w-full overflow-hidden rounded-input border border-border-strong bg-surface-01",
																ratioCss,
															)}
														>
															<img
																src={item.generatedUrl ?? item.url}
																alt={
																	item.generatedUrl
																		? `${item.file.name} IMG-2 结果`
																		: item.file.name
																}
																className="h-full w-full object-contain"
															/>
															{item.status === "generating" ? (
																<div className="absolute inset-0 flex items-center justify-center bg-ink-base/70 backdrop-blur-sm">
																	<LoaderCircle
																		aria-hidden="true"
																		className="h-6 w-6 animate-spin text-accent"
																	/>
																</div>
															) : null}
															{item.status === "ready" ? (
																<div className="absolute right-s-2 top-s-2 flex h-7 w-7 items-center justify-center rounded-pill bg-success text-white">
																	<Check
																		aria-hidden="true"
																		className="h-4 w-4"
																	/>
																</div>
															) : null}
															{item.generationError ? (
																<div className="absolute inset-x-s-2 bottom-s-2 rounded-input border border-danger/30 bg-ink-base/90 px-s-2 py-1.5 text-[11px] leading-4 text-danger">
																	{item.generationError}
																</div>
															) : null}
														</div>
													</div>
													<figcaption className="flex items-center justify-between gap-s-2 border-t border-border-subtle p-s-3">
														<StatusBadge status={item.status} />
														<span className="text-[11px] text-ink-muted">
															{activeRatio} ·{" "}
															{
																ANCHORS.find(
																	(option) => option.value === anchor,
																)?.label
															}
														</span>
													</figcaption>
												</figure>
											))}
										</div>
									)}
								</CardContent>
							</Card>
						</section>

						{mode === "translate" ? (
							<>
								{isProofreadOpen ? (
									<button
										type="button"
										aria-label="关闭文案校对抽屉"
										className="fixed inset-0 z-40 cursor-default bg-ink-base/65 backdrop-blur-sm"
										onClick={() => setIsProofreadOpen(false)}
									/>
								) : null}
								<aside
									aria-label="文案校对抽屉"
									className={cn(
										"fixed inset-y-0 left-0 z-50 w-[75vw] max-w-none border-r border-border-strong bg-surface-01 shadow-2xl transition-transform duration-300",
										isProofreadOpen ? "translate-x-0" : "-translate-x-full",
									)}
								>
									<Card className="h-full overflow-hidden rounded-none border-y-0 border-l-0">
										<CardHeader className="border-b border-border-subtle bg-surface-01 pb-s-4">
											<div className="flex items-start justify-between gap-s-3">
												<div>
													<CardTitle>OCR 校对与翻译</CardTitle>
													<CardDescription className="mt-s-1">
														左侧原图，右侧文案；多图依次向下排列
													</CardDescription>
												</div>
												<div className="flex items-center gap-s-2">
													<Badge variant="secondary">
														{translatedCount}/{items.length} 已翻译
													</Badge>
													<button
														type="button"
														aria-label="关闭文案校对抽屉"
														onClick={() => setIsProofreadOpen(false)}
														className="rounded-input p-1 text-ink-muted hover:bg-surface-03 hover:text-ink-primary"
													>
														<X aria-hidden="true" className="h-4 w-4" />
													</button>
												</div>
											</div>
										</CardHeader>
										<CardContent className="p-0">
											<div className="max-h-[calc(100vh-380px)] min-h-80 overflow-y-auto">
												{items.length === 0 ? (
													<div className="flex min-h-80 flex-col items-center justify-center gap-s-3 px-s-5 text-center">
														<Languages
															aria-hidden="true"
															className="h-8 w-8 text-ink-faint"
														/>
														<p className="text-sm font-medium text-ink-secondary">
															等待上传中文图片
														</p>
														<p className="max-w-xs text-xs leading-5 text-ink-muted">
															识别结果会逐图显示在这里，你可以先修改中文，再确认翻译。
														</p>
													</div>
												) : (
													items.map((item, itemIndex) => (
														<article
															key={item.id}
															className="border-b border-border-subtle p-s-4 last:border-b-0"
														>
															<div className="mb-s-3 flex items-center justify-between gap-s-3">
																<div className="flex min-w-0 items-center gap-s-2">
																	<img
																		src={item.url}
																		alt=""
																		className="h-10 w-10 shrink-0 rounded-input border border-border-subtle object-cover"
																	/>
																	<div className="min-w-0">
																		<p className="truncate text-sm font-medium text-ink-primary">
																			图片 {itemIndex + 1}
																		</p>
																		<p className="truncate text-[11px] text-ink-muted">
																			{item.file.name}
																		</p>
																	</div>
																</div>
																<div className="flex items-center gap-s-2">
																	<Button
																		type="button"
																		variant="outline"
																		size="sm"
																		onClick={() => openEditor(item.id)}
																	>
																		<PencilLine
																			aria-hidden="true"
																			className="h-3.5 w-3.5"
																		/>
																		编辑此图
																	</Button>
																	<StatusBadge status={item.status} />
																</div>
															</div>
															<div className="grid grid-cols-[minmax(280px,42%)_minmax(0,1fr)] gap-s-5">
																<img
																	src={item.url}
																	alt={`${item.file.name} 原图`}
																	className="max-h-[62vh] min-h-[360px] w-full rounded-input border border-border-subtle bg-surface-03 object-contain"
																/>
																<div className="min-w-0 space-y-s-3">
																	{item.ocrError ? (
																		<div className="flex items-center justify-between gap-s-2 rounded-input border border-warning/30 bg-warning/10 px-s-2 py-1.5">
																			<p className="text-[11px] leading-4 text-warning">
																				{item.ocrError}
																			</p>
																			<Button
																				type="button"
																				variant="outline"
																				size="sm"
																				disabled={isRecognizing}
																				onClick={() => retryOcr(item.id)}
																			>
																				<LoaderCircle
																					aria-hidden="true"
																					className={cn(
																						"h-3.5 w-3.5",
																						isRecognizing && "animate-spin",
																					)}
																				/>
																				重试
																			</Button>
																		</div>
																	) : null}
																	{item.status === "ocr-loading" ? (
																		<div className="flex items-center gap-s-2 rounded-input border border-accent/30 bg-accent-wash px-s-2 py-2 text-xs text-accent">
																			<LoaderCircle
																				aria-hidden="true"
																				className="h-3.5 w-3.5 animate-spin"
																			/>
																			正在上传图片并识别文案…
																		</div>
																	) : null}
																	{item.ocr.map((text, copyIndex) => (
																		<div
																			key={`${item.id}-copy-${copyIndex}`}
																			className="space-y-s-2"
																		>
																			<label className="block">
																				<span className="mb-1 flex items-center justify-between gap-s-2 text-[11px] font-medium text-ink-muted">
																					中文 OCR {copyIndex + 1}
																					<button
																						type="button"
																						onClick={() =>
																							removeCopy(item.id, copyIndex)
																						}
																						className="text-ink-faint hover:text-danger"
																						aria-label={`删除中文 OCR ${copyIndex + 1}`}
																					>
																						<X
																							aria-hidden="true"
																							className="h-3.5 w-3.5"
																						/>
																					</button>
																				</span>
																				<textarea
																					rows={2}
																					value={text}
																					onChange={(event) =>
																						updateCopy(
																							item.id,
																							"ocr",
																							copyIndex,
																							event.currentTarget.value,
																						)
																					}
																					className="w-full resize-none rounded-input border border-border-subtle bg-surface-02 px-s-2 py-1.5 text-xs leading-5 text-ink-primary outline-none focus:border-accent"
																				/>
																			</label>
																			{item.translation[copyIndex] !==
																			undefined ? (
																				<label className="block">
																					<span className="mb-1 flex items-center gap-1 text-[11px] font-medium text-accent">
																						<ArrowRight
																							aria-hidden="true"
																							className="h-3 w-3"
																						/>
																						{targetLanguage === "en"
																							? "English"
																							: "Русский"}
																					</span>
																					<textarea
																						rows={2}
																						value={item.translation[copyIndex]}
																						onChange={(event) =>
																							updateCopy(
																								item.id,
																								"translation",
																								copyIndex,
																								event.currentTarget.value,
																							)
																						}
																						className="w-full resize-none rounded-input border border-accent/30 bg-accent-wash px-s-2 py-1.5 text-xs leading-5 text-ink-primary outline-none focus:border-accent"
																					/>
																				</label>
																			) : null}
																		</div>
																	))}
																	<Button
																		type="button"
																		variant="outline"
																		size="sm"
																		className="w-full"
																		onClick={() => addCopy(item.id)}
																	>
																		<Plus
																			aria-hidden="true"
																			className="h-3.5 w-3.5"
																		/>
																		手动添加文案
																	</Button>
																</div>
															</div>
														</article>
													))
												)}
											</div>

											<div className="space-y-s-3 border-t border-border-subtle bg-surface-01 p-s-4">
												<label className="flex cursor-pointer items-start gap-s-3 rounded-input border border-border-subtle bg-surface-02 p-s-3">
													<input
														type="checkbox"
														checked={adaptLongCopy}
														onChange={(event) =>
															setAdaptLongCopy(event.currentTarget.checked)
														}
														className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
													/>
													<span>
														<span className="block text-xs font-medium text-ink-primary">
															IMG-2 自动适配长文案
														</span>
														<span className="mt-1 block text-[11px] leading-4 text-ink-muted">
															生成时自动换行、缩放和调整留白，必要时精简等义表达
														</span>
													</span>
												</label>
												<Button
													type="button"
													variant="secondary"
													className="w-full"
													disabled={items.length === 0 || isTranslating}
													onClick={translateAll}
												>
													{isTranslating ? (
														<LoaderCircle
															aria-hidden="true"
															className="h-4 w-4 animate-spin"
														/>
													) : (
														<Languages aria-hidden="true" className="h-4 w-4" />
													)}
													{isTranslating
														? "小米大模型翻译中…"
														: "确认中文并批量翻译"}
												</Button>
												<div className="grid grid-cols-2 gap-s-2">
													<Button
														type="button"
														disabled={
															items.length === 0 ||
															translatedCount !== items.length
														}
														onClick={generateAll}
													>
														<WandSparkles
															aria-hidden="true"
															className="h-4 w-4"
														/>
														IMG-2 一键生成
													</Button>
													<Button
														type="button"
														variant="outline"
														disabled={items.length === 0}
														onClick={() => openEditor()}
													>
														<PencilLine
															aria-hidden="true"
															className="h-4 w-4"
														/>
														进入编辑器
													</Button>
												</div>
												<p className="text-center text-[11px] leading-4 text-ink-muted">
													先批量生成，再打开编辑器精修文字、位置和画布
												</p>
											</div>
										</CardContent>
									</Card>
								</aside>
							</>
						) : (
							<div className="fixed bottom-s-5 right-s-6 z-20 flex items-center gap-s-3 rounded-card border border-border-strong bg-surface-glass p-s-3 shadow-glass backdrop-blur-xl">
								<div className="hidden px-s-2 sm:block">
									<p className="text-xs font-medium text-ink-primary">
										{items.length} 张图片 · {activeRatio}
									</p>
									<p className="mt-1 text-[11px] text-ink-muted">
										纯扩图，不进行 OCR 或翻译
									</p>
								</div>
								<Button
									type="button"
									disabled={items.length === 0}
									onClick={generateAll}
								>
									<Sparkles aria-hidden="true" className="h-4 w-4" />用 IMG-2
									批量扩图
								</Button>
								<Button
									type="button"
									variant="outline"
									disabled={items.length === 0}
									onClick={() => openEditor()}
								>
									<LayoutTemplate aria-hidden="true" className="h-4 w-4" />
									进入编辑器
								</Button>
							</div>
						)}
					</div>
				</div>
			</main>
			{isEditorOpen && editingItem ? (
				<>
					<button
						type="button"
						aria-label="关闭站内编辑器"
						className="fixed inset-0 z-[60] cursor-default bg-ink-base/80 backdrop-blur-sm"
						onClick={closeEditorToProofreading}
					/>
					<dialog
						open
						aria-label="图片文案编辑器"
						className="fixed inset-s-4 z-[70] grid min-h-0 grid-rows-[auto_1fr] overflow-hidden rounded-card border border-border-strong bg-surface-01 shadow-2xl lg:grid-cols-[minmax(0,1fr)_380px] lg:grid-rows-1"
					>
						<header className="col-span-full flex min-w-0 items-center justify-between gap-s-3 border-b border-border-subtle px-s-5 py-s-3 lg:col-auto lg:row-span-2 lg:row-start-1 lg:hidden">
							<div className="min-w-0">
								<p className="text-sm font-semibold text-ink-primary">
									站内编辑器
								</p>
								<p className="truncate text-[11px] text-ink-muted">
									修改会直接同步到 OCR 校对抽屉，不会打开新页面
								</p>
							</div>
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={closeEditorToProofreading}
							>
								<X aria-hidden="true" className="h-3.5 w-3.5" />
								返回校对
							</Button>
						</header>

						<div className="min-h-0 bg-ink-base p-s-4 lg:col-start-1 lg:row-start-1 lg:p-s-6">
							<div className="flex h-full min-h-0 flex-col">
								<div className="mb-s-3 hidden items-center justify-between gap-s-3 lg:flex">
									<div>
										<p className="text-sm font-semibold text-ink-primary">
											站内编辑器
										</p>
										<p className="text-[11px] text-ink-muted">
											文案修改自动保留在当前任务中
										</p>
									</div>
									<Button
										type="button"
										variant="outline"
										size="sm"
										onClick={closeEditorToProofreading}
									>
										<X aria-hidden="true" className="h-3.5 w-3.5" />
										返回校对
									</Button>
								</div>
								<div className="min-h-0 flex-1 overflow-auto rounded-input border border-border-strong bg-[radial-gradient(var(--border-subtle)_1px,transparent_1px)] bg-[size:16px_16px] p-s-4">
									<img
										src={editingItem.url}
										alt={`${editingItem.file.name} 编辑预览`}
										className="mx-auto block max-h-full max-w-full rounded-sm object-contain shadow-xl"
									/>
								</div>
								<div className="mt-s-3 flex gap-s-2 overflow-x-auto pb-1">
									{items.map((item, index) => (
										<button
											key={item.id}
											type="button"
											onClick={() => setEditingItemId(item.id)}
											className={cn(
												"flex shrink-0 items-center gap-s-2 rounded-input border p-1.5 text-left transition-colors",
												item.id === editingItem.id
													? "border-accent bg-accent-wash"
													: "border-border-subtle bg-surface-02 hover:border-border-strong",
											)}
										>
											<img
												src={item.url}
												alt=""
												className="h-8 w-8 rounded-sm object-cover"
											/>
											<span className="text-[11px] text-ink-secondary">
												图片 {index + 1}
											</span>
										</button>
									))}
								</div>
							</div>
						</div>

						<aside className="min-h-0 overflow-y-auto border-t border-border-subtle bg-surface-01 lg:col-start-2 lg:row-start-1 lg:border-l lg:border-t-0">
							<div className="space-y-s-4 p-s-5">
								<div>
									<div className="flex items-center justify-between gap-s-2">
										<h2 className="text-sm font-semibold text-ink-primary">
											文案与画布
										</h2>
										<Badge variant="secondary">
											图片{" "}
											{items.findIndex((item) => item.id === editingItem.id) +
												1}
										</Badge>
									</div>
									<p className="mt-1 text-[11px] leading-4 text-ink-muted">
										清空输入框只会保留空文本；点击删除按钮才会删除该条文案。
									</p>
								</div>

								<div className="space-y-s-3">
									{editingItem.ocr.map((text, copyIndex) => (
										<div
											key={`${editingItem.id}-editor-copy-${copyIndex}`}
											className="space-y-s-2 rounded-input border border-border-subtle bg-surface-02 p-s-3"
										>
											<div className="flex items-center justify-between gap-s-2">
												<span className="text-[11px] font-medium text-ink-muted">
													中文 OCR {copyIndex + 1}
												</span>
												<button
													type="button"
													onClick={() => removeCopy(editingItem.id, copyIndex)}
													className="rounded p-0.5 text-ink-faint hover:bg-danger/10 hover:text-danger"
													aria-label={`删除文案 ${copyIndex + 1}`}
												>
													<X aria-hidden="true" className="h-3.5 w-3.5" />
												</button>
											</div>
											<textarea
												rows={2}
												value={text}
												onChange={(event) =>
													updateCopy(
														editingItem.id,
														"ocr",
														copyIndex,
														event.currentTarget.value,
													)
												}
												className="w-full resize-none rounded-input border border-border-subtle bg-surface-01 px-s-2 py-1.5 text-xs leading-5 text-ink-primary outline-none focus:border-accent"
											/>
											<label className="block">
												<span className="mb-1 flex items-center gap-1 text-[11px] font-medium text-accent">
													<ArrowRight aria-hidden="true" className="h-3 w-3" />
													{targetLanguage === "en" ? "English" : "Русский"}
												</span>
												<textarea
													rows={2}
													value={editingItem.translation[copyIndex] ?? ""}
													onChange={(event) =>
														updateCopy(
															editingItem.id,
															"translation",
															copyIndex,
															event.currentTarget.value,
														)
													}
													placeholder="确认翻译后可在这里继续润色"
													className="w-full resize-none rounded-input border border-accent/30 bg-accent-wash px-s-2 py-1.5 text-xs leading-5 text-ink-primary outline-none focus:border-accent"
												/>
											</label>
										</div>
									))}
									<Button
										type="button"
										variant="outline"
										size="sm"
										className="w-full"
										onClick={() => addCopy(editingItem.id)}
									>
										<Plus aria-hidden="true" className="h-3.5 w-3.5" />
										添加文案
									</Button>
								</div>

								<div className="border-t border-border-subtle pt-s-4">
									<p className="mb-s-2 text-xs font-medium text-ink-secondary">
										扩图画布
									</p>
									<div className="flex flex-wrap gap-s-2">
										{RATIOS.slice(1).map((option) => (
											<SegmentedOption
												key={option.value}
												value={option.value}
												selected={activeRatio === option.value}
												label={option.label}
												onSelect={(value) => {
													setOutpaintEnabled(true);
													setRatio(value);
												}}
											/>
										))}
									</div>
								</div>
								<Button
									type="button"
									className="w-full"
									onClick={closeEditorToProofreading}
								>
									<Check aria-hidden="true" className="h-4 w-4" />
									保存并返回校对
								</Button>
							</div>
						</aside>
					</dialog>
				</>
			) : null}
		</div>
	);
}
