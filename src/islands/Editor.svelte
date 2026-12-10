<script lang="ts">
import { Editor } from "@tiptap/core";
import LinkExt from "@tiptap/extension-link";
import StarterKit from "@tiptap/starter-kit";
import { onDestroy, onMount } from "svelte";
import "../styles/tokens.css";
import "../styles/article.css";
import "../styles/admin.css";
import {
	renderDoc,
	smallestVariantUrl,
	type TocEntry,
} from "../lib/content/render";
import type { Media } from "../server/db/schema";
import {
	applyLinkHref,
	insertFootnote as insertFootnoteAt,
	insertPullquote as insertPullquoteAt,
	stripLinkAttrs as stripLinkAttrsFn,
	togglePullquote as togglePullquoteAt,
	validateLinkHref,
} from "./editor/inserts";
import {
	docToMarkdown,
	looksLikeMarkdown,
	markdownToTiptap,
} from "./editor/markdown";
import {
	fetchLibrary,
	filesToFigures as filesToFiguresUpload,
	insertFigureAt as insertFigureAtEditor,
	insertFigurePair,
	uploadOneImage,
} from "./editor/media";
import { createFigureView, Footnote, Pullquote } from "./editor/nodes";
import { currentDocJson as currentDocJsonOf } from "./editor/save";
import {
	buildSlashItems,
	deleteSlashText as deleteSlashTextAt,
	filterSlashItems,
	pickSlashItem as pickSlashItemAt,
	type SlashItem,
	slashQueryAfterEdit,
} from "./editor/slash";
import { docToTiptap, tiptapToDoc } from "./editorDoc";
import { fileToVariants, uploadMedia } from "./mediaClient";
import { generateOgImage } from "./ogImage";

interface TagOption {
	id: string;
	slug: string;
	label?: string;
}

interface MediaOption {
	id: string;
	altDefault: string;
	width: number;
	height: number;
}

interface Props {
	postId: string | null;
	initialDoc: string;
	initialUpdatedAt: number;
	locale?: "en" | "id";
	mediaBaseUrl?: string;
	authorName?: string;
	initialTitle?: string;
	initialSlug?: string;
	initialExcerpt?: string;
	initialSeo?: string | null;
	initialCoverId?: string | null;
	initialTagIds?: string[];
	initialPublishedAt?: number | null;
	initialStatus?: "draft" | "published";
	initialFeatured?: boolean;
	allTags?: TagOption[];
	allMedia?: MediaOption[];
}

const {
	postId: initialPostId,
	initialDoc,
	initialUpdatedAt,
	locale = "en",
	mediaBaseUrl = "",
	authorName = "Yudistira Eka Pratama",
	initialTitle = "",
	initialSlug = "",
	initialExcerpt = "",
	initialSeo = null,
	initialCoverId = null,
	initialTagIds = [],
	initialPublishedAt = null,
	initialStatus = "draft",
	initialFeatured = false,
	allTags = [],
	allMedia = [],
}: Props = $props();

const previewUrls = new Map<string, string>();

function previewUrl(mediaId: string): string {
	const known = previewUrls.get(mediaId);
	if (known) return known;
	const prefix = mediaBaseUrl.replace(/\/+$/, "");
	return `${prefix}/media/${mediaId}/preview`;
}

const FigureView = createFigureView(previewUrl);

let element: HTMLElement | null = $state(null);
let titleEl: HTMLInputElement | null = $state(null);
let excerptEl: HTMLTextAreaElement | null = $state(null);
let editor: Editor | null = $state(null);
let saveState: "saved" | "saving" | "offline" | "conflict" = $state("saved");
let dirty = $state(false);
let saveError: string | null = $state(null);
let conflictStamp: number | null = $state(null);
let postId: string | null = $state(initialPostId);
let expectedUpdatedAt = $state(initialUpdatedAt);
let serverUpdatedAt = $state(initialUpdatedAt);
let words = $state(0);
let isBodyEmpty = $state(true);
let focusMode = $state(false);
let uploadingMedia = $state(false);
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let nowTick = $state(Date.now());
let tickTimer: ReturnType<typeof setInterval> | null = null;

// Metadata
let metaTitle = $state(initialTitle);
let metaSlug = $state(initialSlug);
let slugTouched = $state(initialSlug !== "");
let metaExcerpt = $state(initialExcerpt);
let metaSeo = $state(initialSeo ?? "");
let seoOverride = $state(initialSeo !== null && initialSeo !== "");
let metaCover = $state(initialCoverId ?? "");
let metaTags: string[] = $state([...initialTagIds]);
let tagsList: TagOption[] = $state([...allTags]);
let status = $state<"draft" | "published">(initialStatus);
let metaFeatured = $state(initialFeatured);
let publishedAt = $state<number | null>(initialPublishedAt);
let publishedDirty = $state(false);
let publishedInput = $state(
	initialPublishedAt !== null && initialPublishedAt !== undefined
		? new Date(initialPublishedAt).toISOString().slice(0, 16)
		: "",
);

// Local backup recovery
interface LocalBackup {
	title: string;
	slug: string;
	excerpt: string;
	contentJson: string;
	savedAt: number;
}
let localBackup: LocalBackup | null = $state(null);
const backupKey = $derived(`gurat-draft:${postId ?? "new"}`);

function writeLocalBackup(): void {
	if (!editor) return;
	try {
		const payload: LocalBackup = {
			title: metaTitle,
			slug: metaSlug,
			excerpt: metaExcerpt,
			contentJson: currentDocJson(),
			savedAt: Date.now(),
		};
		localStorage.setItem(backupKey, JSON.stringify(payload));
	} catch {
		/* storage quota or private mode */
	}
}

function clearLocalBackup(): void {
	try {
		localStorage.removeItem(backupKey);
		localStorage.removeItem("gurat-draft:new");
	} catch {}
	localBackup = null;
}

function restoreLocalBackup(): void {
	if (!localBackup || !editor) return;
	metaTitle = localBackup.title;
	metaSlug = localBackup.slug;
	slugTouched = localBackup.slug !== "";
	metaExcerpt = localBackup.excerpt;
	try {
		const parsed: unknown = JSON.parse(localBackup.contentJson);
		editor.commands.setContent(docToTiptap(tiptapToDoc(parsed)));
	} catch {}
	localBackup = null;
	markDirty();
	requestAnimationFrame(() => fitExcerpt(excerptEl));
}

function discardLocalBackup(): void {
	clearLocalBackup();
}

// Dialogs & Popovers
let linkDialog: HTMLDialogElement | null = $state(null);
let linkHref = $state("");
let linkError = $state("");
let showDeleteConfirm = $state(false);
let deleteSlug = $state("");

interface LibraryItem {
	id: string;
	altDefault: string;
	width: number;
	height: number;
	variantsJson: string;
	useCount: number;
}

let imageDialog: HTMLDialogElement | null = $state(null);
let library: LibraryItem[] = $state([]);
let libraryFull: Media[] = $state([]);
let libraryError: string | null = $state(null);
let pickerFilter = $state("");
let pickerMediaId = $state("");
let pickerAlt = $state("");
let pickerAltTouched = $state(false);
let pickerDecorative = $state(false);
let pickerCaption = $state("");
let pickerLayout = $state("inline");
let pickerBusy = $state(false);
let pickerError: string | null = $state(null);
let pickerMode: "insert" | "cover" | "pair" = $state("insert");

const filteredLibrary = $derived.by(() => {
	const q = pickerFilter.trim().toLowerCase();
	if (q === "") return library;
	return library.filter(
		(m) =>
			m.altDefault.toLowerCase().includes(q) || m.id.toLowerCase().includes(q),
	);
});

// Share image (OG)
let ogStamp: { title: string; cover: string } | null = $state(null);
let ogStatus: string | null = $state(null);
let ogBusy = $state(false);
const ogStale = $derived(
	ogStamp !== null &&
		(ogStamp.title !== metaTitle || ogStamp.cover !== metaCover),
);

async function generateShareImage(): Promise<void> {
	if (postId === null) {
		ogStatus = "Save the post first, then generate its share image.";
		return;
	}
	ogBusy = true;
	ogStatus = "Generating share image…";
	try {
		const meta = { title: metaTitle, cover: metaCover };
		const blob = await generateOgImage(meta.title || "(untitled)");
		const form = new FormData();
		form.append("image", new File([blob], "og.png", { type: "image/png" }));
		const res = await fetch(`/admin/api/posts/${postId}/og`, {
			method: "PUT",
			body: form,
		});
		if (!res.ok) {
			ogStatus = `Share image upload failed (${res.status}).`;
			return;
		}
		ogStamp = meta;
		ogStatus = "Share image updated.";
	} catch {
		ogStatus = "Share image generation failed.";
	} finally {
		ogBusy = false;
	}
}

function slugify(value: string): string {
	return value
		.toLowerCase()
		.normalize("NFKD")
		.replaceAll(/[\u0300-\u036f]/g, "")
		.replaceAll(/[^a-z0-9]+/g, "-")
		.replaceAll(/^-+|-+$/g, "")
		.slice(0, 150);
}

function onTitleInput(value: string): void {
	metaTitle = value;
	if (!slugTouched) metaSlug = slugify(value);
	markDirty();
}

function wordCount(text: string): number {
	const segmenter = new Intl.Segmenter("en", { granularity: "word" });
	let count = 0;
	for (const seg of segmenter.segment(text)) {
		if (seg.isWordLike === true) count++;
	}
	return count;
}

function refreshStats() {
	if (!editor) return;
	const txt = editor.getText();
	words = wordCount(txt);
	isBodyEmpty = txt.trim() === "" && !docHasContentBlocks();
}

function docHasContentBlocks(): boolean {
	if (!editor) return false;
	const content = editor.getJSON()?.content;
	if (!Array.isArray(content)) return false;
	for (const block of content) {
		if (typeof block !== "object" || block === null) continue;
		const node = block as { type?: unknown; content?: unknown };
		if (node.type !== "paragraph") return true;
		if (Array.isArray(node.content) && node.content.length > 0) return true;
	}
	return false;
}
const hasContentBlocks = $derived.by(() => {
	void words;
	return docHasContentBlocks();
});

const readingMinutes = $derived(Math.max(1, Math.round(words / 200)));

function relTime(stamp: number, now: number): string {
	const mins = Math.max(0, Math.round((now - stamp) / 60000));
	if (mins < 1) return "JUST NOW";
	if (mins < 60) return `${mins} MIN AGO`;
	const hours = Math.round(mins / 60);
	if (hours < 24) return `${hours} HR AGO`;
	return `${Math.round(hours / 24)} DAY${Math.round(hours / 24) === 1 ? "" : "S"} AGO`;
}

const scheduledView = $derived(
	status === "published" && publishedAt !== null && publishedAt > Date.now(),
);
const statusGlyph = $derived(
	status === "published"
		? scheduledView
			? "◐ SCHEDULED"
			: "● PUBLISHED"
		: "○ DRAFT",
);
const statusText = $derived.by(() => {
	if (saveState === "saving") return "SAVING…";
	if (saveState === "offline") return "OFFLINE · SAVED LOCALLY";
	if (saveState === "conflict") return "CONFLICT";
	if (postId === null || serverUpdatedAt === 0) {
		return dirty ? "○ NEW DRAFT · UNSAVED CHANGES" : "○ NEW DRAFT · UNSAVED";
	}
	return `${statusGlyph} · SAVED ${relTime(serverUpdatedAt, nowTick)}`;
});

function markDirty() {
	dirty = true;
	saveError = null;
	if (saveState !== "conflict") saveState = "saving";
	writeLocalBackup();
	if (saveTimer) clearTimeout(saveTimer);
	saveTimer = setTimeout(() => void save(false), 1800);
}

function currentDocJson(): string {
	return currentDocJsonOf(editor, initialDoc);
}

async function readApiError(res: Response): Promise<string> {
	try {
		const b = (await res.json()) as { error?: unknown; detail?: unknown };
		const code = typeof b.error === "string" ? b.error : `HTTP ${res.status}`;
		const detail =
			typeof b.detail === "string" && b.detail !== "" ? ` (${b.detail})` : "";
		if (code === "slug-conflict")
			return "Slug is already used by another post.";
		if (code === "bad-request" && detail.includes("title"))
			return "Add a title before saving.";
		if (code === "bad-request" && detail.includes("slug"))
			return "Slug must be lowercase letters, numbers, and hyphens.";
		return `${code}${detail}`;
	} catch {
		return `Save failed (HTTP ${res.status})`;
	}
}

async function save(overwrite: boolean): Promise<boolean> {
	if (!editor) return false;
	if (saveTimer) {
		clearTimeout(saveTimer);
		saveTimer = null;
	}
	if (!navigator.onLine) {
		saveState = "offline";
		writeLocalBackup();
		return false;
	}
	// If post is brand new and title/slug are both empty, keep as unsaved local draft instead of 400 error.
	if (postId === null && metaTitle.trim() === "" && metaSlug.trim() === "") {
		saveState = "saved";
		return false;
	}
	const effectiveTitle = metaTitle.trim() || "Untitled";
	const effectiveSlug =
		metaSlug.trim() || slugify(effectiveTitle) || `draft-${Date.now()}`;
	if (metaSlug.trim() === "") metaSlug = effectiveSlug;

	saveState = "saving";
	const coverValue = metaCover;
	const base = {
		locale,
		slug: effectiveSlug,
		title: effectiveTitle,
		excerpt: metaExcerpt,
		seoDescription: seoOverride ? metaSeo || null : null,
		coverMediaId: coverValue === "" ? null : coverValue,
		tagIds: [...metaTags],
		featured: metaFeatured,
		contentJson: currentDocJson(),
		...(publishedDirty ? { publishedAt } : {}),
	};

	try {
		let res: Response;
		if (postId === null) {
			res = await fetch("/admin/api/posts", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(base),
			});
		} else {
			res = await fetch(`/admin/api/posts/${postId}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					...base,
					expectedUpdatedAt: overwrite ? serverUpdatedAt : expectedUpdatedAt,
				}),
			});
		}
		if (res.status === 409) {
			const data = (await res.json()) as {
				error?: string;
				currentUpdatedAt?: number;
			};
			if (data.error === "slug-conflict") {
				saveError = "That slug is already in use. Change it in DETAILS.";
				saveState = "saved";
				return false;
			}
			conflictStamp = data.currentUpdatedAt ?? null;
			serverUpdatedAt = data.currentUpdatedAt ?? serverUpdatedAt;
			saveState = "conflict";
			return false;
		}
		if (!res.ok) {
			saveError = await readApiError(res);
			saveState = "saved";
			return false;
		}
		const data = (await res.json()) as {
			post: { id: string; updatedAt: number };
		};
		const wasNew = postId === null;
		postId = data.post.id;
		expectedUpdatedAt = data.post.updatedAt;
		serverUpdatedAt = data.post.updatedAt;
		dirty = false;
		publishedDirty = false;
		saveError = null;
		saveState = "saved";
		clearLocalBackup();
		if (wasNew) {
			window.history.replaceState(null, "", `/admin/posts/${data.post.id}`);
		}
		return true;
	} catch {
		saveState = navigator.onLine ? "saved" : "offline";
		saveError = "Network error while saving. Local backup preserved.";
		return false;
	}
}

async function reloadServer() {
	window.location.reload();
}

async function overwriteMine() {
	await save(true);
}

// Pre-publish checklist modal.
let publishDialog: HTMLDialogElement | null = $state(null);
let publishBusy = $state(false);
let publishError: string | null = $state(null);
const checklistTitle = $derived(metaTitle.trim() !== "");
const checklistSlug = $derived(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(metaSlug));
const checklistBody = $derived(words > 0 || hasContentBlocks);
const checklistCover = $derived(metaCover !== "");
const checklistReady = $derived(
	checklistTitle && checklistSlug && checklistBody,
);

function fitExcerpt(el: HTMLTextAreaElement | null): void {
	if (!el) return;
	el.style.height = "auto";
	el.style.height = `${el.scrollHeight}px`;
}

function openPublishDialog(): void {
	publishError = null;
	publishDialog?.showModal();
}

async function publishHint(res: Response): Promise<string> {
	let body: { error?: unknown; detail?: unknown } = {};
	try {
		body = (await res.json()) as { error?: unknown; detail?: unknown };
	} catch {
		body = {};
	}
	const code = typeof body.error === "string" ? body.error : "";
	const detail = typeof body.detail === "string" ? body.detail : "";
	if (code === "validation" && detail === "title")
		return "Add a title before publishing";
	if (code === "validation" && detail === "slug")
		return "Fix the slug (lowercase-hyphen) before publishing";
	if (code === "render" && detail !== "")
		return `Fix the broken block at ${detail} before publishing`;
	if (code === "media" && detail === "unknown cover")
		return "Pick a valid cover image before publishing";
	if (code === "schema" && detail !== "")
		return `Fix the invalid block at ${detail} before publishing`;
	return `publish failed (${res.status})`;
}

async function confirmPublish(): Promise<void> {
	if (publishBusy || !checklistReady) return;
	publishBusy = true;
	publishError = null;
	try {
		const dirtyJson = dirty || postId === null ? currentDocJson() : undefined;
		if (dirty || postId === null) {
			const ok = await save(false);
			if (!ok) {
				if (saveState === "conflict")
					throw new Error("save failed — resolve the conflict first");
				throw new Error(saveError ?? "save failed");
			}
		}
		if (!postId) throw new Error("save the post first");
		const res = await fetch(`/admin/api/posts/${postId}/publish`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(
				dirtyJson ? { contentJson: dirtyJson, expectedUpdatedAt } : {},
			),
		});
		if (!res.ok) throw new Error(await publishHint(res));
		const data = (await res.json()) as {
			post: { id: string; updatedAt: number; publishedAt?: number | null };
		};
		expectedUpdatedAt = data.post.updatedAt;
		serverUpdatedAt = data.post.updatedAt;
		if (data.post.publishedAt !== undefined)
			publishedAt = data.post.publishedAt;
		dirty = false;
		status = "published";
		publishDialog?.close();
	} catch (err) {
		publishError = err instanceof Error ? err.message : "publish failed";
	} finally {
		publishBusy = false;
	}
}

async function unpublish() {
	if (!postId) return;
	const res = await fetch(`/admin/api/posts/${postId}/unpublish`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: "{}",
	});
	if (!res.ok) return;
	const data = (await res.json()) as { post: { updatedAt: number } };
	expectedUpdatedAt = data.post.updatedAt;
	serverUpdatedAt = data.post.updatedAt;
	dirty = false;
	status = "draft";
}

async function remove() {
	if (!postId) return;
	const res = await fetch(`/admin/api/posts/${postId}`, {
		method: "DELETE",
		headers: { "Content-Type": "application/json" },
		body: "{}",
	});
	if (res.ok) {
		clearLocalBackup();
		window.location.href = "/admin/posts";
	}
}

function stripLinkAttrs(html: string): string {
	return stripLinkAttrsFn(html);
}

function openLinkDialog() {
	linkHref = (editor?.getAttributes("link").href as string) ?? "";
	linkError = "";
	linkDialog?.showModal();
}

function bubbleLinkOpen(): void {
	linkHref = (editor?.getAttributes("link").href as string) ?? "";
	linkError = "";
	showLinkPopover = true;
}

function applyLink() {
	if (!editor) return;
	const href = linkHref.trim();
	if (href !== "") {
		const error = validateLinkHref(href);
		if (error !== null) {
			linkError = error;
			return;
		}
	}
	applyLinkHref(editor, href);
	linkDialog?.close();
	showLinkPopover = false;
	refreshSelection();
	markDirty();
}

function insertPullquote() {
	insertPullquoteAt(editor);
	markDirty();
}

function insertFootnote() {
	insertFootnoteAt(editor);
	markDirty();
}

function togglePullquote(): void {
	togglePullquoteAt(editor);
	refreshSelection();
	markDirty();
}

function beforeUnload(e: BeforeUnloadEvent) {
	if (dirty) e.preventDefault();
}

interface MediaListResponse {
	media?: (Media & { useCount?: number })[];
}

async function refreshLibrary(): Promise<void> {
	libraryError = null;
	try {
		const {
			items,
			raw,
			previewUrls: urls,
		} = await fetchLibrary({
			fetchMedia: async () => {
				const res = await fetch("/admin/api/media");
				if (!res.ok) throw new Error(`library failed (${res.status})`);
				return (await res.json()) as MediaListResponse;
			},
			mediaBaseUrl,
		});
		library = items;
		libraryFull = raw;
		for (const [id, url] of urls) previewUrls.set(id, url);
	} catch (err) {
		libraryError = err instanceof Error ? err.message : "library failed";
	}
}

function openImageDialog(mode: "insert" | "cover" | "pair" = "insert"): void {
	pickerMode = mode;
	pickerFilter = "";
	pickerMediaId = "";
	pickerAlt = "";
	pickerAltTouched = false;
	pickerDecorative = false;
	pickerCaption = "";
	pickerLayout = mode === "pair" ? "pair" : "inline";
	pickerError = null;
	imageDialog?.showModal();
	void refreshLibrary();
}

function selectLibraryItem(item: LibraryItem): void {
	pickerMediaId = item.id;
	if (!pickerAltTouched) {
		pickerAlt = item.altDefault || "Photo";
		pickerAltTouched = pickerAlt !== "";
	}
}

function insertFigureAt(
	mediaId: string,
	alt: string,
	caption: string,
	layout: string,
): void {
	insertFigureAtEditor(editor, mediaId, alt, caption, layout);
	markDirty();
}

function insertFromPicker(): void {
	if (pickerMediaId === "") {
		pickerError = "Choose an image first.";
		return;
	}
	if (pickerMode === "cover") {
		metaCover = pickerMediaId;
		imageDialog?.close();
		markDirty();
		return;
	}
	const alt = pickerDecorative ? "" : pickerAlt.trim() || "Photo";
	if (pickerMode === "pair") {
		insertFigurePair(editor, pickerMediaId, alt, pickerCaption.trim());
		markDirty();
	} else {
		insertFigureAt(pickerMediaId, alt, pickerCaption.trim(), pickerLayout);
	}
	imageDialog?.close();
}

async function pickerUpload(file: File): Promise<void> {
	pickerBusy = true;
	pickerError = null;
	const fallbackAlt = file.name
		.replace(/\.[^.]+$/, "")
		.replaceAll(/[-_]+/g, " ");
	const altToUse = pickerAlt.trim() || fallbackAlt;
	try {
		const { id } = await uploadOneImage(file, altToUse, {
			fetchMedia: async () => ({ media: [] }),
			mediaBaseUrl,
			fileToVariants,
			uploadMedia,
		});
		await refreshLibrary();
		pickerMediaId = id;
		if (!pickerAltTouched) {
			pickerAlt = altToUse;
			pickerAltTouched = true;
		}
		markDirty();
	} catch (err) {
		pickerError = err instanceof Error ? err.message : "upload failed";
	} finally {
		pickerBusy = false;
	}
}

async function filesToFigures(files: File[]): Promise<void> {
	if (!editor) return;
	uploadingMedia = true;
	try {
		await filesToFiguresUpload(editor, files, {
			fetchMedia: async () => ({ media: [] }),
			mediaBaseUrl,
			fileToVariants,
			uploadMedia,
			onPreview: (id, url) => previewUrls.set(id, url),
			onError: (msg) => {
				saveError = msg || "Image upload failed.";
				saveState = "saved";
			},
		});
		markDirty();
	} finally {
		uploadingMedia = false;
	}
}

// Selection-driven floating UI + empty-line `+` trigger
let selTick = $state(0);
let bubblePos: { x: number; y: number } | null = $state(null);
let bubbleForFigure = $state(false);
let showLinkPopover = $state(false);
let emptyLineTop: number | null = $state(null);
let selectedFig: {
	mediaId: string;
	alt: string;
	caption: string;
	layout: string;
} | null = $state(null);

function clampX(x: number, pad = 160): number {
	if (typeof window === "undefined") return x;
	return Math.min(Math.max(x, pad), window.innerWidth - pad);
}

function refreshSelection(): void {
	selTick++;
	if (!editor) {
		bubblePos = null;
		selectedFig = null;
		emptyLineTop = null;
		return;
	}
	try {
		const sel = editor.state.selection as unknown as {
			empty: boolean;
			from: number;
			$from?: { parent: { type: { name: string }; content: { size: number } } };
			node?: { type: { name: string }; attrs: Record<string, string> };
		};
		if (
			sel.empty &&
			sel.$from?.parent?.type?.name === "paragraph" &&
			sel.$from.parent.content.size === 0
		) {
			const c = editor.view.coordsAtPos(sel.from);
			emptyLineTop = c.top;
		} else {
			emptyLineTop = null;
		}

		if (!sel.empty && !showLinkPopover) {
			const coords = editor.view.coordsAtPos(sel.from);
			bubblePos = {
				x: clampX((coords.left + coords.right) / 2),
				y: Math.max(56, coords.top),
			};
			bubbleForFigure = false;
		} else if (!showLinkPopover) {
			bubblePos = null;
			bubbleForFigure = false;
		}
		const node = sel.node;
		if (node && node.type.name === "figure") {
			const coords = editor.view.coordsAtPos(sel.from);
			bubblePos = {
				x: clampX((coords.left + coords.right) / 2),
				y: Math.max(56, coords.top),
			};
			bubbleForFigure = true;
			selectedFig = {
				mediaId: node.attrs.mediaId ?? "",
				alt: node.attrs.alt ?? "",
				caption: node.attrs.caption ?? "",
				layout: node.attrs.layout ?? "inline",
			};
		} else {
			selectedFig = null;
		}
	} catch {
		if (!showLinkPopover) bubblePos = null;
		selectedFig = null;
		emptyLineTop = null;
	}
}

function setFigureLayout(layout: string): void {
	editor?.chain().focus().updateAttributes("figure", { layout }).run();
	if (selectedFig) selectedFig = { ...selectedFig, layout };
	markDirty();
}

function setFigureCaption(caption: string): void {
	editor?.chain().focus().updateAttributes("figure", { caption }).run();
	if (selectedFig) selectedFig = { ...selectedFig, caption };
	markDirty();
}

function setFigureAlt(alt: string): void {
	editor?.chain().focus().updateAttributes("figure", { alt }).run();
	if (selectedFig) selectedFig = { ...selectedFig, alt };
	markDirty();
}

function removeSelectedFigure(): void {
	editor?.chain().focus().deleteSelection().run();
	selectedFig = null;
	bubblePos = null;
	markDirty();
}

// Slash menu
let slashOpen = $state(false);
let slashFrom = $state(0);
let slashQuery = $state("");
let slashIndex = $state(0);
let slashPos: { x: number; y: number } | null = $state(null);
let slashArmed = false;

function slashItems(): SlashItem[] {
	return buildSlashItems({
		openImageDialog,
		setPickerLayout: (layout) => {
			pickerLayout = layout;
		},
		insertHorizontalRule: () => {
			editor?.chain().focus().setHorizontalRule().run();
			markDirty();
		},
		toggleBlockquote: () => {
			editor?.chain().focus().toggleBlockquote().run();
			refreshSelection();
			markDirty();
		},
		toggleHeading: (level) => {
			editor?.chain().focus().toggleHeading({ level }).run();
			refreshSelection();
			markDirty();
		},
		toggleBulletList: () => {
			editor?.chain().focus().toggleBulletList().run();
			refreshSelection();
			markDirty();
		},
		toggleOrderedList: () => {
			editor?.chain().focus().toggleOrderedList().run();
			refreshSelection();
			markDirty();
		},
		toggleCodeBlock: () => {
			editor?.chain().focus().toggleCodeBlock().run();
			refreshSelection();
			markDirty();
		},
		insertPullquote: () => insertPullquote(),
		insertFootnote: () => insertFootnote(),
	});
}

const slashFiltered = $derived(filterSlashItems(slashItems(), slashQuery));

function openSlashMenu(): void {
	if (!editor) return;
	slashOpen = true;
	slashQuery = "";
	slashIndex = 0;
	try {
		const coords = editor.view.coordsAtPos(editor.state.selection.from);
		const x =
			typeof window !== "undefined"
				? Math.min(coords.left, window.innerWidth - 280)
				: coords.left;
		const y =
			typeof window !== "undefined"
				? Math.min(coords.bottom + 4, window.innerHeight - 260)
				: coords.bottom + 4;
		slashPos = { x: Math.max(16, x), y: Math.max(60, y) };
	} catch {
		slashPos = null;
	}
}

function closeSlashMenu(): void {
	slashOpen = false;
	slashQuery = "";
	slashIndex = 0;
	slashPos = null;
}

function pickSlashItem(item: SlashItem): void {
	pickSlashItemAt(editor, item, slashFrom, () => closeSlashMenu());
}

function syncSlashQuery(): void {
	if (!editor || !slashOpen) return;
	const result = slashQueryAfterEdit(editor, slashFrom);
	if (result.close) {
		closeSlashMenu();
		return;
	}
	slashQuery = result.query;
	slashIndex = 0;
}

// DETAILS slide-over + inline tag creation
let detailsOpen = $state(false);
let detailsEl: HTMLElement | null = $state(null);
let tagPickerOpen = $state(false);
let tagFilter = $state("");
let tagCreateBusy = $state(false);
let tagCreateError = $state<string | null>(null);
const tagSuggestions = $derived(
	tagsList.filter(
		(t) =>
			!metaTags.includes(t.id) &&
			(t.slug.toLowerCase().includes(tagFilter.toLowerCase()) ||
				(t.label ?? t.slug).toLowerCase().includes(tagFilter.toLowerCase())),
	),
);
const canCreateTag = $derived.by(() => {
	const clean = tagFilter.trim();
	const slug = slugify(clean);
	if (clean === "" || slug === "") return false;
	return !tagsList.some((t) => t.slug === slug);
});
const detailsPrevFocus: { el: Element | null } = { el: null };

function openDetails(): void {
	detailsPrevFocus.el = document.activeElement;
	detailsOpen = true;
	requestAnimationFrame(() => {
		detailsEl
			?.querySelector<HTMLElement>("button, input, select, textarea")
			?.focus();
	});
}

function closeDetails(): void {
	detailsOpen = false;
	tagPickerOpen = false;
	(detailsPrevFocus.el as HTMLElement | null)?.focus?.();
}

function trapDetailsTab(e: KeyboardEvent): void {
	if (e.key !== "Tab" || !detailsEl) return;
	const items = [
		...detailsEl.querySelectorAll<HTMLElement>(
			'button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])',
		),
	].filter((el) => el.offsetParent !== null);
	if (items.length === 0) return;
	const first = items[0];
	const last = items[items.length - 1];
	if (e.shiftKey && document.activeElement === first) {
		e.preventDefault();
		last.focus();
	} else if (!e.shiftKey && document.activeElement === last) {
		e.preventDefault();
		first.focus();
	}
}

function setScheduleMode(mode: "now" | "schedule"): void {
	if (mode === "now") {
		publishedAt = null;
		publishedInput = "";
	} else if (publishedAt === null) {
		const d = new Date(Date.now() + 3600000);
		publishedInput = d.toISOString().slice(0, 16);
		publishedAt = d.getTime();
	}
	publishedDirty = true;
	markDirty();
}

function onPublishedInput(value: string): void {
	publishedInput = value;
	publishedAt = value === "" ? null : new Date(value).getTime();
	publishedDirty = true;
	markDirty();
}

function addTag(id: string): void {
	if (!metaTags.includes(id)) {
		metaTags = [...metaTags, id];
		markDirty();
	}
	tagFilter = "";
	tagCreateError = null;
}

async function createInlineTag(): Promise<void> {
	const name = tagFilter.trim();
	const slug = slugify(name);
	if (!name || !slug || tagCreateBusy) return;
	tagCreateBusy = true;
	tagCreateError = null;
	try {
		const res = await fetch("/admin/api/tags", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ slug, label: name }),
		});
		if (!res.ok) {
			tagCreateError = `Could not create tag (${res.status}).`;
			return;
		}
		const data = (await res.json()) as {
			tag: { id: string; slug: string; labelEn?: string };
		};
		tagsList = [
			...tagsList,
			{ id: data.tag.id, slug: data.tag.slug, label: data.tag.labelEn ?? name },
		];
		addTag(data.tag.id);
	} catch {
		tagCreateError = "Network error creating tag.";
	} finally {
		tagCreateBusy = false;
	}
}

function removeTag(id: string): void {
	metaTags = metaTags.filter((t) => t !== id);
	markDirty();
}

function tagLabel(id: string): string {
	const found = tagsList.find((t) => t.id === id);
	return found?.label ?? found?.slug ?? id;
}

// Markdown export
let mdStatus = $state<string | null>(null);
function buildCurrentMarkdown(): string {
	const json = editor ? editor.getJSON() : { type: "doc", content: [] };
	const doc = tiptapToDoc(json);
	return docToMarkdown(doc, {
		title: metaTitle || "Untitled",
		excerpt: metaExcerpt,
		slug: metaSlug || slugify(metaTitle) || "untitled",
		tags: metaTags.map(tagLabel),
	});
}

async function copyMarkdown(): Promise<void> {
	const md = buildCurrentMarkdown();
	if (navigator.clipboard) {
		await navigator.clipboard.writeText(md);
		mdStatus = "Markdown copied.";
		setTimeout(() => {
			mdStatus = null;
		}, 2000);
	}
}

function downloadMarkdown(): void {
	const md = buildCurrentMarkdown();
	const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = `${metaSlug || slugify(metaTitle) || "post"}.md`;
	a.click();
	URL.revokeObjectURL(url);
}

// Full-fidelity PREVIEW mode
let previewOpen = $state(false);
let previewWidth: "desktop" | "mobile" = $state("desktop");
let previewHtml = $state("");
let previewToc: TocEntry[] = $state([]);
let previewError: string | null = $state(null);

function refreshPreview(): void {
	previewError = null;
	if (!editor) {
		previewHtml = "";
		previewToc = [];
		return;
	}
	try {
		const media = new Map<string, Media>();
		for (const m of libraryFull) media.set(m.id, m);
		const doc = tiptapToDoc(editor.getJSON());
		const result = renderDoc(doc, {
			locale: "en",
			media,
			baseUrl: mediaBaseUrl,
			coverMediaId: metaCover === "" ? null : metaCover,
		});
		previewHtml = result.html;
		previewToc = result.toc;
	} catch (err) {
		previewHtml = "";
		previewToc = [];
		previewError = err instanceof Error ? err.message : "preview failed";
	}
}

function togglePreview(): void {
	previewOpen = !previewOpen;
	if (previewOpen) refreshPreview();
}

function toggleFocus(): void {
	focusMode = !focusMode;
	document.body.dataset.focus = focusMode ? "true" : "false";
}

function coverSrc(): string {
	if (metaCover === "") return "";
	const full = libraryFull.find((m) => m.id === metaCover);
	if (full) {
		try {
			return smallestVariantUrl(full, mediaBaseUrl);
		} catch {}
	}
	if (
		library.some((m) => m.id === metaCover) ||
		allMedia.some((m) => m.id === metaCover)
	) {
		return previewUrl(metaCover);
	}
	return "";
}

function globalKeydown(e: KeyboardEvent): void {
	if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
		e.preventDefault();
		void save(false);
		return;
	}
	if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "p") {
		e.preventDefault();
		togglePreview();
		return;
	}
	if (e.key === "Escape") {
		if (slashOpen) {
			closeSlashMenu();
			return;
		}
		if (showLinkPopover) {
			showLinkPopover = false;
			return;
		}
		if (detailsOpen) {
			closeDetails();
			return;
		}
		return;
	}
	const target = e.target as HTMLElement | null;
	const inField =
		target !== null &&
		(target.tagName === "INPUT" ||
			target.tagName === "TEXTAREA" ||
			target.tagName === "SELECT" ||
			target.isContentEditable);
	if (inField || slashOpen) return;
	if (e.key.toLowerCase() === "f" && !e.metaKey && !e.ctrlKey && !e.altKey) {
		toggleFocus();
	} else if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
		e.preventDefault();
		editor?.chain().focus().run();
		slashFrom = editor?.state.selection.from ?? 0;
		openSlashMenu();
	}
}

onMount(() => {
	void (async () => {
		await refreshLibrary();
		let parsed: unknown;
		try {
			parsed = JSON.parse(initialDoc);
		} catch {
			parsed = { type: "doc", content: [] };
		}
		editor = new Editor({
			element: element as HTMLElement,
			extensions: [
				StarterKit.configure({
					heading: { levels: [2, 3, 4] },
					link: false,
				}),
				LinkExt.configure({
					openOnClick: false,
					HTMLAttributes: { rel: "noopener noreferrer" },
				}),
				Footnote,
				Pullquote,
				FigureView,
			],
			content: docToTiptap(tiptapToDoc(parsed)),
			editorProps: {
				transformPastedHTML: (html) => stripLinkAttrs(html),
				handleKeyDown: (_view, event) => {
					if (
						(event.metaKey || event.ctrlKey) &&
						event.key.toLowerCase() === "k"
					) {
						event.preventDefault();
						openLinkDialog();
						return true;
					}
					if (slashOpen) {
						const list = slashFiltered;
						if (event.key === "ArrowDown") {
							event.preventDefault();
							slashIndex =
								list.length === 0 ? 0 : (slashIndex + 1) % list.length;
							return true;
						}
						if (event.key === "ArrowUp") {
							event.preventDefault();
							slashIndex =
								list.length === 0
									? 0
									: (slashIndex - 1 + list.length) % list.length;
							return true;
						}
						if (event.key === "Enter") {
							const item = list[slashIndex];
							if (item) {
								event.preventDefault();
								pickSlashItem(item);
								return true;
							}
						}
						if (event.key === "Escape") {
							event.preventDefault();
							closeSlashMenu();
							return true;
						}
						return false;
					}
					if (event.key === "/") {
						slashArmed = true;
						try {
							slashFrom = editor?.state.selection.from ?? 0;
						} catch {
							slashFrom = 0;
						}
					}
					return false;
				},
				handleDrop: (_view, event) => {
					const files = event.dataTransfer?.files;
					if (!files || files.length === 0) return false;
					const images = [...files].filter((f) => f.type.startsWith("image/"));
					if (images.length === 0) return false;
					event.preventDefault();
					void filesToFigures(images);
					return true;
				},
				handlePaste: (_view, event) => {
					const files = event.clipboardData?.files;
					if (files && files.length > 0) {
						const images = [...files].filter((f) =>
							f.type.startsWith("image/"),
						);
						if (images.length > 0) {
							event.preventDefault();
							void filesToFigures(images);
							return true;
						}
					}
					const html = event.clipboardData?.getData("text/html") ?? "";
					const text = event.clipboardData?.getData("text/plain") ?? "";
					if (html === "" && text !== "" && looksLikeMarkdown(text) && editor) {
						event.preventDefault();
						const doc = markdownToTiptap(text);
						editor
							.chain()
							.focus()
							.insertContent(docToTiptap(doc).content ?? [])
							.run();
						markDirty();
						return true;
					}
					return false;
				},
			},
			onUpdate: ({ editor: e }) => {
				refreshStats();
				if (slashArmed) {
					slashArmed = false;
					try {
						slashFrom = e.state.selection.from - 1;
					} catch {
						slashFrom = 0;
					}
					openSlashMenu();
				} else if (slashOpen) {
					syncSlashQuery();
				}
				refreshSelection();
				if (previewOpen) refreshPreview();
				markDirty();
			},
			onSelectionUpdate: () => {
				refreshSelection();
			},
			onTransaction: () => {
				selTick++;
			},
			onCreate: ({ editor: e }) => {
				const txt = e.getText();
				words = wordCount(txt);
				isBodyEmpty = txt.trim() === "" && !docHasContentBlocks();
			},
		});

		// Check local draft recovery
		try {
			const rawBackup = localStorage.getItem(backupKey);
			if (rawBackup) {
				const parsedBackup = JSON.parse(rawBackup) as LocalBackup;
				if (
					parsedBackup.savedAt > serverUpdatedAt &&
					(parsedBackup.title !== metaTitle ||
						parsedBackup.excerpt !== metaExcerpt ||
						parsedBackup.contentJson !== initialDoc)
				) {
					localBackup = parsedBackup;
				}
			}
		} catch {}

		window.addEventListener("beforeunload", beforeUnload);
		window.addEventListener("keydown", globalKeydown);
		fitExcerpt(excerptEl);
		tickTimer = setInterval(() => {
			nowTick = Date.now();
		}, 30000);
		nowTick = Date.now();
	})();
});

onDestroy(() => {
	if (saveTimer) clearTimeout(saveTimer);
	if (tickTimer) clearInterval(tickTimer);
	window.removeEventListener("beforeunload", beforeUnload);
	window.removeEventListener("keydown", globalKeydown);
	if (focusMode) delete document.body.dataset.focus;
	editor?.destroy();
	editor = null;
});
</script>

<div class="ed" class:ed-focus={focusMode} class:ed-preview={previewOpen}>
	<!-- Sticky top bar -->
	<header class="ed-top">
		<a class="ed-back" href="/admin/posts">← ALL POSTS</a>
		<p class="ed-status" role="status" aria-live="polite">
			{statusText}
			{#if metaFeatured}
				<span class="ed-featured-pill"> · ★ FEATURED</span>
			{/if}
			{#if uploadingMedia}
				<span> · UPLOADING IMAGE…</span>
			{/if}
		</p>
		<div class="ed-top-actions">
			<button
				type="button"
				class="ed-btn ed-btn-ghost"
				onclick={() => void save(false)}
				title="Save (Ctrl/Cmd + S)"
			>
				SAVE
			</button>
			<button
				type="button"
				class="ed-btn ed-btn-ghost"
				aria-pressed={previewOpen}
				onclick={togglePreview}
			>
				PREVIEW
			</button>
			<button
				type="button"
				class="ed-btn ed-btn-ghost"
				aria-expanded={detailsOpen}
				onclick={() => (detailsOpen ? closeDetails() : openDetails())}
			>
				DETAILS
			</button>
			<button
				type="button"
				class="ed-btn ed-btn-solid"
				onclick={openPublishDialog}
			>
				Publish
			</button>
		</div>
	</header>

	<!-- Slim sticky formatting toolbar (hidden in Focus Mode and Preview) -->
	{#if !focusMode && !previewOpen}
		<div class="ed-toolbar" role="toolbar" aria-label="Formatting toolbar" data-sel={selTick}>
			<button
				type="button"
				class="ed-tb-btn"
				aria-pressed={editor?.isActive("heading", { level: 2 }) ?? false}
				title="Heading 2"
				onclick={() => {
					editor?.chain().focus().toggleHeading({ level: 2 }).run();
					markDirty();
				}}
			>
				H2
			</button>
			<button
				type="button"
				class="ed-tb-btn"
				aria-pressed={editor?.isActive("heading", { level: 3 }) ?? false}
				title="Heading 3"
				onclick={() => {
					editor?.chain().focus().toggleHeading({ level: 3 }).run();
					markDirty();
				}}
			>
				H3
			</button>
			<span class="ed-tb-sep" aria-hidden="true"></span>
			<button
				type="button"
				class="ed-tb-btn"
				aria-pressed={editor?.isActive("bold") ?? false}
				title="Bold (Ctrl+B)"
				onclick={() => {
					editor?.chain().focus().toggleBold().run();
					markDirty();
				}}
			>
				<strong>B</strong>
			</button>
			<button
				type="button"
				class="ed-tb-btn"
				aria-pressed={editor?.isActive("italic") ?? false}
				title="Italic (Ctrl+I)"
				onclick={() => {
					editor?.chain().focus().toggleItalic().run();
					markDirty();
				}}
			>
				<em>I</em>
			</button>
			<button
				type="button"
				class="ed-tb-btn"
				aria-pressed={editor?.isActive("code") ?? false}
				title="Inline code"
				onclick={() => {
					editor?.chain().focus().toggleCode().run();
					markDirty();
				}}
			>
				&lt;/&gt;
			</button>
			<button
				type="button"
				class="ed-tb-btn"
				aria-pressed={editor?.isActive("link") ?? false}
				title="Link (Ctrl+K)"
				onclick={openLinkDialog}
			>
				Link
			</button>
			<span class="ed-tb-sep" aria-hidden="true"></span>
			<button
				type="button"
				class="ed-tb-btn"
				aria-pressed={editor?.isActive("bulletList") ?? false}
				title="Bullet list"
				onclick={() => {
					editor?.chain().focus().toggleBulletList().run();
					markDirty();
				}}
			>
				• List
			</button>
			<button
				type="button"
				class="ed-tb-btn"
				aria-pressed={editor?.isActive("orderedList") ?? false}
				title="Numbered list"
				onclick={() => {
					editor?.chain().focus().toggleOrderedList().run();
					markDirty();
				}}
			>
				1. List
			</button>
			<button
				type="button"
				class="ed-tb-btn"
				aria-pressed={editor?.isActive("blockquote") ?? false}
				title="Quote"
				onclick={() => {
					editor?.chain().focus().toggleBlockquote().run();
					markDirty();
				}}
			>
				Quote
			</button>
			<button
				type="button"
				class="ed-tb-btn"
				aria-pressed={editor?.isActive("pullquote") ?? false}
				title="Pullquote"
				onclick={togglePullquote}
			>
				Pullquote
			</button>
			<button
				type="button"
				class="ed-tb-btn"
				aria-pressed={editor?.isActive("codeBlock") ?? false}
				title="Code block"
				onclick={() => {
					editor?.chain().focus().toggleCodeBlock().run();
					markDirty();
				}}
			>
				Code
			</button>
			<button
				type="button"
				class="ed-tb-btn"
				title="Divider"
				onclick={() => {
					editor?.chain().focus().setHorizontalRule().run();
					markDirty();
				}}
			>
				—
			</button>
			<button
				type="button"
				class="ed-tb-btn"
				title="Footnote"
				onclick={insertFootnote}
			>
				Note
			</button>
			<button
				type="button"
				class="ed-tb-btn"
				title="Insert image"
				onclick={() => openImageDialog("insert")}
			>
				Image
			</button>
			<span class="ed-tb-sep" aria-hidden="true"></span>
			<button
				type="button"
				class="ed-tb-btn"
				disabled={!(editor?.can().undo() ?? false)}
				title="Undo"
				onclick={() => editor?.chain().focus().undo().run()}
			>
				↶
			</button>
			<button
				type="button"
				class="ed-tb-btn"
				disabled={!(editor?.can().redo() ?? false)}
				title="Redo"
				onclick={() => editor?.chain().focus().redo().run()}
			>
				↷
			</button>
		</div>
	{/if}

	{#if localBackup !== null}
		<div class="ed-conflict ed-recovery" role="status">
			<p>Unsaved local draft found ({relTime(localBackup.savedAt, nowTick)}).</p>
			<button type="button" class="ed-btn ed-btn-solid" onclick={restoreLocalBackup}>
				Restore draft
			</button>
			<button type="button" class="ed-btn ed-btn-ghost" onclick={discardLocalBackup}>
				Discard
			</button>
		</div>
	{/if}

	{#if saveState === "conflict"}
		<div class="ed-conflict" role="alert">
			<p>
				Someone else saved this post (server stamp {conflictStamp}). Your
				version is intact.
			</p>
			<button type="button" class="ed-btn ed-btn-ghost" onclick={reloadServer}>
				Reload server version
			</button>
			<button type="button" class="ed-btn ed-btn-solid" onclick={overwriteMine}>
				Overwrite with mine
			</button>
		</div>
	{:else if saveError !== null}
		<div class="ed-conflict" role="alert">
			<p>Save failed: {saveError}</p>
			<button type="button" class="ed-btn ed-btn-solid" onclick={overwriteMine}>
				Retry save
			</button>
			<button type="button" class="ed-btn ed-btn-ghost" onclick={() => (saveError = null)}>
				Dismiss
			</button>
		</div>
	{/if}

	<div class="ed-main">
		<!-- Centered writing column -->
		<main class="ed-canvas">
			{#if !previewOpen}
				{#if metaCover !== ""}
					<figure class="ed-cover">
						{#if coverSrc() !== ""}
							<img src={coverSrc()} alt="" />
						{/if}
						<figcaption class="ed-cover-actions">
							<button
								type="button"
								class="ed-btn ed-btn-ghost"
								onclick={() => openImageDialog("cover")}
							>
								[CHANGE COVER]
							</button>
							<button
								type="button"
								class="ed-btn ed-btn-ghost"
								onclick={() => {
									metaCover = "";
									markDirty();
								}}
							>
								[REMOVE]
							</button>
						</figcaption>
					</figure>
				{:else}
					<p class="ed-cover-empty">
						<button
							type="button"
							class="ed-btn ed-btn-ghost"
							onclick={() => openImageDialog("cover")}
						>
							[ADD COVER]
						</button>
					</p>
				{/if}
				<label class="ed-title-label" for="meta-title">Title</label>
				<input
					bind:this={titleEl}
					id="meta-title"
					class="ed-title"
					value={metaTitle}
					maxlength={300}
					placeholder="Untitled"
					autocomplete="off"
					oninput={(e) => onTitleInput((e.target as HTMLInputElement).value)}
					onkeydown={(e) => {
						if (e.key === "Enter") {
							e.preventDefault();
							excerptEl?.focus();
						}
					}}
				/>
				<textarea
					bind:this={excerptEl}
					id="meta-excerpt"
					class="ed-subtitle"
					value={metaExcerpt}
					maxlength={500}
					rows={1}
					placeholder="Write a one-line subtitle or summary…"
					aria-label="Excerpt"
					oninput={(e) => {
						const ta = e.target as HTMLTextAreaElement;
						metaExcerpt = ta.value;
						fitExcerpt(ta);
						markDirty();
					}}
					onkeydown={(e) => {
						if (e.key === "Enter" && !e.shiftKey) {
							e.preventDefault();
							editor?.chain().focus().run();
						}
					}}
				/>

				<div class="ed-body-wrap">
					{#if emptyLineTop !== null && !slashOpen && !focusMode}
						<button
							type="button"
							class="ed-plus-btn"
							style={`top: ${emptyLineTop}px;`}
							aria-label="Insert block"
							title="Insert block (/)"
							onclick={() => {
								editor?.chain().focus().run();
								slashFrom = editor?.state.selection.from ?? 0;
								openSlashMenu();
							}}
						>
							+
						</button>
					{/if}
					{#if isBodyEmpty}
						<p class="ed-body-placeholder" aria-hidden="true">
							Start writing, paste Markdown, drop an image, or type / to insert blocks…
						</p>
					{/if}
					<div class="article-body ed-body" bind:this={element}></div>
				</div>

				{#if selectedFig !== null}
					<div class="ed-fig-panel" role="region" aria-label="Selected figure options">
						<div class="ed-fig-row">
							<span class="ed-fig-label">LAYOUT</span>
							{#each ["inline", "offset", "wide", "full", "pair", "triptych"] as layout (layout)}
								<button
									type="button"
									class="ed-pill"
									aria-pressed={selectedFig.layout === layout}
									onclick={() => setFigureLayout(layout)}
								>
									{layout}
								</button>
							{/each}
							<button
								type="button"
								class="ed-pill"
								onclick={() => openImageDialog("insert")}
							>
								Replace
							</button>
							<button
								type="button"
								class="ed-pill ed-pill-danger"
								onclick={removeSelectedFigure}
							>
								Remove
							</button>
						</div>
						<div class="ed-caption-row">
							<label for="ed-figalt">Alt</label>
							<input
								id="ed-figalt"
								value={selectedFig.alt}
								placeholder="Describe this image for screen readers…"
								maxlength={200}
								autocomplete="off"
								oninput={(e) =>
									setFigureAlt((e.target as HTMLInputElement).value)}
							/>
						</div>
						<div class="ed-caption-row">
							<label for="ed-figcaption">Caption</label>
							<input
								id="ed-figcaption"
								value={selectedFig.caption}
								placeholder="Add a caption…"
								maxlength={300}
								autocomplete="off"
								oninput={(e) =>
									setFigureCaption((e.target as HTMLInputElement).value)}
							/>
						</div>
					</div>
				{/if}
			{:else}
				<div class="ed-preview-bar" role="toolbar" aria-label="Preview width">
					<button
						type="button"
						class="ed-btn ed-btn-ghost"
						aria-pressed={previewWidth === "desktop"}
						onclick={() => (previewWidth = "desktop")}
					>
						DESKTOP
					</button>
					<button
						type="button"
						class="ed-btn ed-btn-ghost"
						aria-pressed={previewWidth === "mobile"}
						onclick={() => (previewWidth = "mobile")}
					>
						MOBILE
					</button>
				</div>
				{#if previewError !== null}
					<p class="ed-error" role="status">{previewError}</p>
				{:else}
					<article
						class="ed-preview-article"
						class:ed-preview-mobile={previewWidth === "mobile"}
					>
						<header class="ed-preview-head">
							<p class="mono ed-muted">
								PREVIEW · {readingMinutes} MIN READ
								{#if metaTags.length > 0}
									{" · "}{tagLabel(metaTags[0] ?? "")}
								{/if}
							</p>
							<h1 class="ed-preview-title">{metaTitle || "(untitled)"}</h1>
							{#if metaExcerpt !== ""}
								<p class="ed-preview-lede">{metaExcerpt}</p>
							{/if}
							<p class="mono ed-muted">Written by {authorName}</p>
						</header>
						{#if coverSrc() !== ""}
							<div class="ed-preview-cover">
								<img src={coverSrc()} alt="" />
							</div>
						{/if}
						{#if previewToc.length > 0}
							<nav class="ed-preview-toc" aria-label="Table of contents">
								<p class="mono ed-muted">CONTENTS</p>
								<ul>
									{#each previewToc as entry (entry.id)}
										<li><a href={`#${entry.id}`}>{entry.text}</a></li>
									{/each}
								</ul>
							</nav>
						{/if}
						<div class="article-body ed-preview-doc">
							{@html previewHtml}
						</div>
					</article>
				{/if}
			{/if}
		</main>

		<!-- DETAILS slide-over -->
		{#if detailsOpen}
			<aside
				class="ed-details"
				aria-label="Post details"
				bind:this={detailsEl}
				onkeydown={trapDetailsTab}
			>
				<div class="ed-details-head">
					<h2>DETAILS</h2>
					<button
						type="button"
						class="ed-btn ed-btn-ghost"
						aria-expanded={detailsOpen}
						onclick={closeDetails}
					>
						CLOSE ✕
					</button>
				</div>

				<section aria-label="Featured pinning">
					<h3>LANDING PAGE</h3>
					<label class="ed-check-row">
						<input
							type="checkbox"
							checked={metaFeatured}
							onchange={(e) => {
								metaFeatured = (e.target as HTMLInputElement).checked;
								markDirty();
							}}
						/>
						<span>Pin as Featured Hero</span>
					</label>
				</section>

				<section aria-label="Slug">
					<h3>SLUG</h3>
					<label class="ed-field">
						<span class="ed-visually-hidden">Slug</span>
						<input
							id="meta-slug"
							value={metaSlug}
							maxlength={150}
							autocomplete="off"
							oninput={(e) => {
								metaSlug = (e.target as HTMLInputElement).value;
								slugTouched = true;
								markDirty();
							}}
						/>
					</label>
					{#if status === "published"}
						<p class="ed-warn" role="note">
							Published post: changing the slug breaks existing links.
						</p>
					{/if}
				</section>

				<section aria-label="Excerpt">
					<h3>EXCERPT</h3>
					<textarea
						value={metaExcerpt}
						maxlength={500}
						rows={3}
						aria-label="Excerpt"
						oninput={(e) => {
							const ta = e.target as HTMLTextAreaElement;
							metaExcerpt = ta.value;
							fitExcerpt(ta);
							markDirty();
						}}
					/>
				</section>

				<section aria-label="Tags">
					<h3>TAGS</h3>
					<ul class="ed-chips">
						{#each metaTags as id (id)}
							<li class="ed-chip">
								<span>{tagLabel(id)}</span>
								<button
									type="button"
									aria-label={`Remove tag ${tagLabel(id)}`}
									onclick={() => removeTag(id)}
								>
									×
								</button>
							</li>
						{/each}
					</ul>
					<button
						type="button"
						class="ed-btn ed-btn-ghost"
						aria-expanded={tagPickerOpen}
						onclick={() => (tagPickerOpen = !tagPickerOpen)}
					>
						+ add tag
					</button>
					{#if tagPickerOpen}
						<label class="ed-field">
							<span class="ed-visually-hidden">Filter or create tag</span>
							<input
								value={tagFilter}
								placeholder="filter or type new tag…"
								aria-label="Filter or create tag"
								autocomplete="off"
								oninput={(e) => {
									tagFilter = (e.target as HTMLInputElement).value;
								}}
							/>
						</label>
						{#if canCreateTag}
							<button
								type="button"
								class="ed-btn ed-btn-solid ed-tag-create"
								disabled={tagCreateBusy}
								onclick={() => void createInlineTag()}
							>
								{tagCreateBusy ? "Creating…" : `+ Create "${tagFilter.trim()}"`}
							</button>
						{/if}
						{#if tagCreateError}<p class="ed-error">{tagCreateError}</p>{/if}
						<ul role="listbox" aria-label="Available tags" class="ed-taglist">
							{#each tagSuggestions as t (t.id)}
								<li
									role="option"
									aria-selected="false"
									tabindex="0"
									onclick={() => addTag(t.id)}
									onkeydown={(e) => {
										if (e.key === "Enter" || e.key === " ") {
											e.preventDefault();
											addTag(t.id);
										}
									}}
								>
									{t.label ?? t.slug}
								</li>
							{:else}
								{#if !canCreateTag}
									<li class="ed-muted">No matching tags.</li>
								{/if}
							{/each}
						</ul>
					{/if}
				</section>

				<section aria-label="Publish schedule">
					<h3>PUBLISH</h3>
					<div role="group" aria-label="Publish timing">
						<button
							type="button"
							class="ed-pill"
							aria-pressed={publishedAt === null}
							onclick={() => setScheduleMode("now")}
						>
							now
						</button>
						<button
							type="button"
							class="ed-pill"
							aria-pressed={publishedAt !== null}
							onclick={() => setScheduleMode("schedule")}
						>
							schedule
						</button>
					</div>
					<label class="ed-field">
						<span>Published at (future = scheduled)</span>
						<input
							id="meta-published"
							type="datetime-local"
							value={publishedInput}
							oninput={(e) =>
								onPublishedInput((e.target as HTMLInputElement).value)}
						/>
					</label>
				</section>

				<section aria-label="SEO description">
					<h3>SEO DESCRIPTION</h3>
					{#if !seoOverride}
						<p class="ed-muted">
							uses the excerpt ·
							<button
								type="button"
								class="ed-link"
								onclick={() => {
									seoOverride = true;
									metaSeo = metaExcerpt;
									markDirty();
								}}
							>
								edit
							</button>
						</p>
					{:else}
						<textarea
							id="meta-seo"
							value={metaSeo}
							maxlength={320}
							rows={3}
							aria-label="SEO description"
							oninput={(e) => {
								metaSeo = (e.target as HTMLTextAreaElement).value;
								markDirty();
							}}
						/>
					{/if}
				</section>

				<section aria-label="Cover image">
					<h3>COVER</h3>
					{#if coverSrc() !== ""}
						<img class="ed-details-cover" src={coverSrc()} alt="" />
					{/if}
					<div class="ed-row">
						<button
							type="button"
							class="ed-btn ed-btn-ghost"
							onclick={() => openImageDialog("cover")}
						>
							{metaCover ? "Change cover" : "Choose cover"}
						</button>
						{#if metaCover !== ""}
							<button
								type="button"
								class="ed-btn ed-btn-ghost"
								onclick={() => {
									metaCover = "";
									markDirty();
								}}
							>
								Remove
							</button>
						{/if}
					</div>
				</section>

				<section aria-label="Share image">
					<h3>SHARE IMAGE</h3>
					{#if postId === null}
						<p class="ed-muted">Save the post first, then generate its share image.</p>
					{:else}
						<button
							type="button"
							class="ed-btn ed-btn-ghost"
							onclick={() => void generateShareImage()}
							disabled={ogBusy}
						>
							{ogBusy ? "Generating…" : "Generate share image"}
						</button>
						{#if ogStale}
							<p class="ed-warn" role="status">
								Title or cover changed since the last share image — regenerate
								to refresh link previews.
							</p>
						{/if}
						{#if ogStatus !== null}
							<p class="ed-muted" role="status">{ogStatus}</p>
						{/if}
					{/if}
				</section>

				<section aria-label="Export">
					<h3>EXPORT</h3>
					<div class="ed-row">
						<button type="button" class="ed-btn ed-btn-ghost" onclick={() => void copyMarkdown()}>
							Copy Markdown
						</button>
						<button type="button" class="ed-btn ed-btn-ghost" onclick={downloadMarkdown}>
							Download .md
						</button>
					</div>
					{#if mdStatus}<p class="ed-muted" role="status">{mdStatus}</p>{/if}
				</section>

				<section aria-label="Danger zone">
					<h3>DANGER</h3>
					<div class="ed-row">
						{#if status === "published"}
							<button
								type="button"
								class="ed-btn ed-btn-ghost"
								onclick={() => void unpublish()}
							>
								Unpublish
							</button>
						{/if}
						<button
							type="button"
							class="ed-btn ed-btn-ghost"
							onclick={() => {
								showDeleteConfirm = true;
							}}
						>
							Delete
						</button>
					</div>
					{#if showDeleteConfirm}
						<label class="ed-field">
							<span>Type the slug to confirm delete</span>
							<input
								bind:value={deleteSlug}
								aria-label="Type the slug to confirm delete"
								autocomplete="off"
							/>
						</label>
						<button
							type="button"
							class="ed-btn ed-btn-ghost"
							disabled={deleteSlug !== metaSlug}
							onclick={() => void remove()}
						>
							Confirm delete
						</button>
					{/if}
				</section>
			</aside>
		{/if}
	</div>

	<!-- Bottom status bar -->
	<footer class="ed-bottom">
		<span>{words} WORDS · {readingMinutes} MIN READ</span>
		<span class="ed-bottom-actions">
			<button
				type="button"
				class="ed-link"
				aria-pressed={focusMode}
				onclick={toggleFocus}
			>
				F FOCUS
			</button>
			<button
				type="button"
				class="ed-link"
				onclick={() => {
					editor?.chain().focus().run();
					slashFrom = editor?.state.selection.from ?? 0;
					openSlashMenu();
				}}
			>
				/ INSERT
			</button>
			<button type="button" class="ed-link" onclick={togglePreview}>
				⌘P PREVIEW
			</button>
		</span>
	</footer>

	<!-- Floating bubble menu -->
	{#if bubblePos !== null && !previewOpen}
		<div
			class="ed-bubble"
			role="toolbar"
			aria-label={bubbleForFigure ? "Figure layout" : "Formatting"}
			style={`left: ${bubblePos.x}px; top: ${bubblePos.y}px;`}
		>
			{#if bubbleForFigure}
				{#each ["inline", "wide", "full", "pair"] as layout (layout)}
					<button
						type="button"
						class="ed-bubble-btn"
						aria-pressed={selectedFig?.layout === layout}
						onclick={() => setFigureLayout(layout)}
					>
						{layout.toUpperCase()}
					</button>
				{/each}
			{:else}
				<button
					type="button"
					class="ed-bubble-btn"
					aria-pressed={editor?.isActive("bold") ?? false}
					aria-label="Bold"
					onclick={() => {
						editor?.chain().focus().toggleBold().run();
						refreshSelection();
						markDirty();
					}}
				>
					<strong>B</strong>
				</button>
				<button
					type="button"
					class="ed-bubble-btn"
					aria-pressed={editor?.isActive("italic") ?? false}
					aria-label="Italic"
					onclick={() => {
						editor?.chain().focus().toggleItalic().run();
						refreshSelection();
						markDirty();
					}}
				>
					<em>I</em>
				</button>
				<button
					type="button"
					class="ed-bubble-btn"
					aria-label="Link"
					onclick={bubbleLinkOpen}
				>
					link
				</button>
				<button
					type="button"
					class="ed-bubble-btn"
					aria-label="Image"
					onclick={() => openImageDialog("insert")}
				>
					img
				</button>
				<button
					type="button"
					class="ed-bubble-btn"
					aria-pressed={editor?.isActive("blockquote") ?? false}
					aria-label="Quote"
					onclick={() => {
						editor?.chain().focus().toggleBlockquote().run();
						refreshSelection();
						markDirty();
					}}
				>
					“”
				</button>
				<button
					type="button"
					class="ed-bubble-btn"
					aria-pressed={editor?.isActive("heading", { level: 2 }) ?? false}
					aria-label="Heading 2"
					onclick={() => {
						editor?.chain().focus().toggleHeading({ level: 2 }).run();
						refreshSelection();
						markDirty();
					}}
				>
					H2
				</button>
				<button
					type="button"
					class="ed-bubble-btn"
					aria-pressed={editor?.isActive("pullquote") ?? false}
					aria-label="Pullquote"
					onclick={togglePullquote}
				>
					“ ”
				</button>
			{/if}
			{#if showLinkPopover}
				<form
					class="ed-link-pop"
					onsubmit={(e) => {
						e.preventDefault();
						applyLink();
					}}
				>
					<label>
						<span class="ed-visually-hidden">Link URL</span>
						<input
							value={linkHref}
							placeholder="https://…"
							aria-label="Link URL"
							inputmode="url"
							autocomplete="off"
							oninput={(e) => {
								linkHref = (e.target as HTMLInputElement).value;
							}}
						/>
					</label>
					{#if linkError}<p class="ed-error">{linkError}</p>{/if}
					<button type="submit" class="ed-bubble-btn">Apply</button>
					<button
						type="button"
						class="ed-bubble-btn"
						onclick={() => {
							showLinkPopover = false;
							refreshSelection();
						}}
					>
						Cancel
					</button>
				</form>
			{/if}
		</div>
	{/if}

	<!-- Slash combobox -->
	{#if slashOpen && !previewOpen}
		<div
			class="ed-slash"
			role="listbox"
			aria-label="Insert"
			style={slashPos !== null
				? `left: ${slashPos.x}px; top: ${slashPos.y}px;`
				: undefined}
		>
			{#each slashFiltered as item, i (item.id)}
				<button
					type="button"
					role="option"
					aria-selected={i === slashIndex}
					class="ed-slash-item"
					class:ed-slash-active={i === slashIndex}
					onclick={() => pickSlashItem(item)}
					onmouseenter={() => (slashIndex = i)}
				>
					<span class="ed-slash-title">{item.label}</span>
					<span class="ed-slash-desc">{item.description}</span>
				</button>
			{:else}
				<p class="ed-muted">No matches — Esc to dismiss.</p>
			{/each}
		</div>
	{/if}

	<!-- Link dialog -->
	<dialog bind:this={linkDialog} aria-label="Edit link" class="ed-dialog">
		<form method="dialog" class="ed-dialog-form">
			<h2>Insert / Edit Link</h2>
			<label class="ed-field">
				<span>URL (http(s), mailto, or site-relative)</span>
				<input bind:value={linkHref} aria-label="Link URL" inputmode="url" placeholder="https://…" />
			</label>
			{#if linkError}<p class="ed-error">{linkError}</p>{/if}
			<div class="ed-row">
				<button type="button" class="ed-btn ed-btn-solid" onclick={applyLink}>Apply</button>
				<button type="submit" class="ed-btn ed-btn-ghost">Cancel</button>
			</div>
		</form>
	</dialog>

	<!-- Visual Thumbnail Media Picker -->
	<dialog bind:this={imageDialog} aria-label="Insert image" class="ed-dialog ed-dialog-wide">
		<form method="dialog" class="ed-dialog-form">
			<div class="ed-details-head">
				<h2>{pickerMode === "cover" ? "Choose Cover Image" : "Insert Image"}</h2>
				<button type="submit" class="ed-btn ed-btn-ghost">✕</button>
			</div>
			{#if libraryError}<p class="ed-error">{libraryError}</p>{/if}

			<div class="ed-picker-top">
				<input
					type="search"
					class="ed-picker-search"
					placeholder="Filter library by alt text…"
					bind:value={pickerFilter}
				/>
				<label class="ed-btn ed-btn-ghost ed-upload-label">
					{pickerBusy ? "Uploading…" : "+ Upload new"}
					<input
						type="file"
						accept="image/jpeg,image/png,image/webp"
						aria-label="Upload new image"
						class="ed-visually-hidden"
						onchange={(e) => {
							const f = (e.target as HTMLInputElement).files?.[0];
							if (f) void pickerUpload(f);
						}}
					/>
				</label>
			</div>

			<div class="ed-thumb-grid" role="listbox" aria-label="Media library">
				{#each filteredLibrary as item (item.id)}
					<button
						type="button"
						class="ed-thumb-card"
						role="option"
						aria-selected={pickerMediaId === item.id}
						onclick={() => selectLibraryItem(item)}
					>
						<img src={previewUrl(item.id)} alt={item.altDefault || ""} loading="lazy" />
						<span class="ed-thumb-meta">{item.width}×{item.height}</span>
					</button>
				{:else}
					<p class="ed-muted">No images yet. Upload one above.</p>
				{/each}
			</div>

			{#if pickerMode !== "cover"}
				<div class="ed-picker-fields">
					<label class="ed-field">
						<span>Alt text</span>
						<input
							bind:value={pickerAlt}
							aria-label="Image alt text"
							placeholder="Describe the photo…"
							oninput={() => {
								pickerAltTouched = true;
							}}
						/>
					</label>
					<label class="ed-field">
						<span>Caption (optional)</span>
						<input bind:value={pickerCaption} aria-label="Image caption" placeholder="Shown below photo…" />
					</label>
					<label class="ed-field">
						<span>Layout</span>
						<select bind:value={pickerLayout} aria-label="Image layout">
							<option value="inline">inline</option>
							<option value="offset">offset</option>
							<option value="wide">wide</option>
							<option value="full">full</option>
							<option value="pair">pair</option>
							<option value="triptych">triptych</option>
						</select>
					</label>
				</div>
				<label class="ed-check-row">
					<input
						type="checkbox"
						bind:checked={pickerDecorative}
						aria-label="Decorative image"
					/>
					<span>Decorative image (empty alt)</span>
				</label>
			{/if}

			{#if pickerError}<p class="ed-error">{pickerError}</p>{/if}
			<div class="ed-row">
				<button
					type="button"
					class="ed-btn ed-btn-solid"
					onclick={insertFromPicker}
					disabled={pickerMediaId === ""}
				>
					{pickerMode === "cover" ? "Set cover" : "Insert"}
				</button>
				<button type="submit" class="ed-btn ed-btn-ghost">Cancel</button>
			</div>
		</form>
	</dialog>

	<!-- Pre-publish checklist -->
	<dialog bind:this={publishDialog} aria-label="Publish checklist" class="ed-dialog">
		<form method="dialog" class="ed-dialog-form">
			<h2>Publish checklist</h2>
			<ul class="ed-checklist">
				<li aria-label={checklistTitle ? "Title present" : "Title missing"}>
					{checklistTitle ? "✓" : "✕"} Title present
				</li>
				<li aria-label={checklistSlug ? "Slug valid" : "Slug invalid"}>
					{checklistSlug ? "✓" : "✕"} Slug valid
				</li>
				<li aria-label={checklistBody ? "Body non-empty" : "Body empty"}>
					{checklistBody ? "✓" : "✕"} Content non-empty
				</li>
				<li>
					{checklistCover ? "✓" : "!"} Cover image{checklistCover
						? " set"
						: " (optional)"}
				</li>
			</ul>
			{#if publishError}<p class="ed-error">{publishError}</p>{/if}
			<div class="ed-row">
				<button
					type="button"
					class="ed-btn ed-btn-solid"
					disabled={!checklistReady || publishBusy}
					onclick={() => void confirmPublish()}
				>
					{publishBusy ? "Publishing…" : "Confirm publish"}
				</button>
				<button type="submit" class="ed-btn ed-btn-ghost">Cancel</button>
			</div>
		</form>
	</dialog>
</div>

<style>
	.ed {
		display: flex;
		flex-direction: column;
		min-height: 100%;
		background: var(--bg);
		color: var(--ink);
		color-scheme: light dark;
	}
	.ed-top {
		position: sticky;
		top: 0;
		z-index: 30;
		display: flex;
		align-items: center;
		gap: 1rem;
		padding: 0.6rem 1rem;
		border-bottom: 1px solid var(--line);
		background: var(--bg);
	}
	.ed-toolbar {
		position: sticky;
		top: 2.85rem;
		z-index: 25;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 0.25rem;
		padding: 0.4rem 1rem;
		border-bottom: 1px solid var(--line);
		background: var(--surface, var(--bg));
	}
	.ed-tb-btn {
		font-family: var(--font-mono, monospace);
		font-size: 0.72rem;
		padding: 0.28rem 0.55rem;
		border: 1px solid transparent;
		border-radius: 0.25rem;
		background: transparent;
		color: var(--ink);
		cursor: pointer;
	}
	.ed-tb-btn:hover:not(:disabled) {
		border-color: var(--line);
		background: var(--bg);
	}
	.ed-tb-btn[aria-pressed="true"] {
		background: var(--ink);
		color: var(--bg);
	}
	.ed-tb-btn:disabled {
		opacity: 0.35;
		cursor: not-allowed;
	}
	.ed-tb-sep {
		width: 1px;
		height: 1.1rem;
		background: var(--line);
		margin-inline: 0.25rem;
	}
	.ed-back {
		font-family: var(--font-mono, monospace);
		font-size: 0.75rem;
		letter-spacing: 0.08em;
		color: var(--ink);
		text-decoration: none;
		white-space: nowrap;
	}
	.ed-status {
		flex: 1;
		text-align: center;
		font-family: var(--font-mono, monospace);
		font-size: 0.72rem;
		letter-spacing: 0.08em;
		color: var(--muted);
		margin: 0;
	}
	.ed-featured-pill {
		color: var(--ink);
		font-weight: 500;
	}
	.ed-top-actions {
		display: flex;
		gap: 0.45rem;
		align-items: center;
	}
	.ed-btn {
		font-family: var(--font-mono, monospace);
		font-size: 0.75rem;
		letter-spacing: 0.08em;
		padding: 0.42rem 0.85rem;
		border: 1px solid var(--ink);
		background: transparent;
		color: var(--ink);
		cursor: pointer;
		border-radius: var(--radius, 0.25rem);
	}
	.ed-btn-solid {
		background: var(--ink);
		color: var(--bg);
	}
	.ed-btn:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
	.ed-btn-ghost[aria-pressed="true"],
	.ed-btn-ghost[aria-expanded="true"] {
		background: var(--ink);
		color: var(--bg);
	}
	.ed-conflict {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		flex-wrap: wrap;
		border-bottom: 1px solid var(--error, currentColor);
		padding: 0.65rem 1rem;
		font-family: var(--font-mono, monospace);
		font-size: 0.78rem;
	}
	.ed-conflict p {
		margin: 0;
		flex: 1;
	}
	.ed-recovery {
		border-bottom-color: var(--ink);
		background: var(--surface, var(--bg));
	}
	.ed-main {
		display: flex;
		align-items: stretch;
		justify-content: center;
		flex: 1;
		position: relative;
	}
	.ed-canvas {
		width: min(100%, calc(68ch + 2rem));
		min-width: 0;
		padding: 2rem 1rem 6rem;
		min-height: calc(100dvh - 12rem);
		overflow-x: clip;
	}
	.ed-body .layout-full {
		margin-inline: 0;
	}
	.ed-cover img {
		width: 100%;
		height: auto;
		display: block;
		border-radius: var(--radius, 0.25rem);
	}
	.ed-cover-actions {
		display: flex;
		gap: 0.5rem;
		margin-top: 0.5rem;
	}
	.ed-cover-empty {
		margin: 0 0 1rem;
	}
	.ed-title-label {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0 0 0 0);
	}
	.ed-title {
		width: 100%;
		border: none;
		background: transparent;
		color: var(--ink);
		font-family: var(--font-display, serif);
		font-size: clamp(2rem, 5vw, 3rem);
		font-weight: 500;
		line-height: 1.1;
		padding: 0;
		margin: 0 0 0.5rem;
	}
	.ed-title:focus {
		outline: none;
	}
	.ed-subtitle {
		width: 100%;
		border: none;
		background: transparent;
		color: var(--muted);
		font-family: var(--font-body, serif);
		font-style: italic;
		font-size: 1.15rem;
		resize: none;
		overflow: hidden;
		padding: 0;
		margin: 0 0 2rem;
	}
	.ed-subtitle:focus {
		outline: none;
	}
	.ed-body-wrap {
		position: relative;
	}
	.ed-body-placeholder {
		position: absolute;
		top: 0;
		left: 0;
		pointer-events: none;
		color: var(--muted);
		opacity: 0.65;
		font-style: italic;
		margin: 0;
	}
	.ed-plus-btn {
		position: fixed;
		left: max(0.75rem, calc(50% - 34ch - 1.75rem));
		width: 1.5rem;
		height: 1.5rem;
		border-radius: 50%;
		border: 1px solid var(--line);
		background: var(--bg);
		color: var(--muted);
		font-family: var(--font-mono, monospace);
		font-size: 0.95rem;
		line-height: 1;
		padding: 0;
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		z-index: 15;
	}
	.ed-plus-btn:hover {
		color: var(--ink);
		border-color: var(--ink);
	}
	.ed-body :global(.tiptap) {
		min-height: 60dvh;
	}
	.ed-body :global(.tiptap:focus) {
		outline: none;
	}
	.ed-fig-panel {
		border: 1px solid var(--line);
		border-radius: var(--radius, 0.25rem);
		padding: 0.75rem;
		margin-top: 0.75rem;
		background: var(--surface, var(--bg));
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}
	.ed-fig-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.35rem;
	}
	.ed-fig-label {
		font-family: var(--font-mono, monospace);
		font-size: 0.7rem;
		letter-spacing: 0.08em;
		color: var(--muted);
		margin-right: 0.25rem;
	}
	.ed-caption-row {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		font-family: var(--font-mono, monospace);
		font-size: 0.75rem;
	}
	.ed-caption-row label {
		min-width: 4rem;
		color: var(--muted);
	}
	.ed-caption-row input {
		flex: 1;
		font: inherit;
		background: transparent;
		color: var(--ink);
		border: none;
		border-bottom: 1px solid var(--line);
		padding: 0.25rem 0;
	}
	.ed-details {
		position: fixed;
		top: 0;
		right: 0;
		bottom: 0;
		z-index: 40;
		width: min(23rem, 92vw);
		border-left: 1px solid var(--line);
		background: var(--surface, var(--bg));
		padding: 1rem;
		display: flex;
		flex-direction: column;
		gap: 1.2rem;
		overflow-y: auto;
		box-shadow: -8px 0 24px rgb(0 0 0 / 0.25);
	}
	.ed-details h2 {
		font-family: var(--font-mono, monospace);
		font-size: 0.8rem;
		letter-spacing: 0.1em;
		margin: 0;
	}
	.ed-details h3 {
		font-family: var(--font-mono, monospace);
		font-size: 0.7rem;
		letter-spacing: 0.1em;
		color: var(--muted);
		margin: 0 0 0.5rem;
	}
	.ed-details-head {
		display: flex;
		justify-content: space-between;
		align-items: center;
	}
	.ed-details-cover {
		width: 100%;
		aspect-ratio: 16 / 10;
		object-fit: cover;
		margin-bottom: 0.5rem;
		border-radius: var(--radius, 0.25rem);
	}
	.ed-check-row {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-family: var(--font-mono, monospace);
		font-size: 0.78rem;
		cursor: pointer;
	}
	.ed-field {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-family: var(--font-mono, monospace);
		font-size: 0.75rem;
		margin-top: 0.5rem;
	}
	.ed-field input,
	.ed-field select,
	.ed-field textarea,
	.ed-details input,
	.ed-details select,
	.ed-details textarea {
		font-family: var(--font-mono, monospace);
		font-size: 0.8rem;
		background: var(--bg);
		color: var(--ink);
		border: 1px solid var(--line);
		padding: 0.4rem 0.5rem;
		max-width: 100%;
	}
	.ed-pill {
		font-family: var(--font-mono, monospace);
		font-size: 0.72rem;
		padding: 0.25rem 0.65rem;
		border: 1px solid var(--ink);
		background: transparent;
		color: var(--ink);
		cursor: pointer;
		border-radius: var(--radius, 0.25rem);
	}
	.ed-pill[aria-pressed="true"] {
		background: var(--ink);
		color: var(--bg);
	}
	.ed-pill-danger {
		border-color: var(--error, #b91c1c);
		color: var(--error, #b91c1c);
	}
	.ed-muted {
		font-family: var(--font-mono, monospace);
		font-size: 0.75rem;
		color: var(--muted);
	}
	.ed-warn {
		font-family: var(--font-mono, monospace);
		font-size: 0.75rem;
		border: 1px solid var(--ink);
		padding: 0.5rem;
	}
	.ed-error {
		font-family: var(--font-mono, monospace);
		font-size: 0.75rem;
		color: var(--error, inherit);
	}
	.ed-link {
		background: none;
		border: none;
		padding: 0;
		font: inherit;
		color: inherit;
		text-decoration: underline;
		cursor: pointer;
	}
	.ed-row {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	.ed-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
		list-style: none;
		padding: 0;
		margin: 0 0 0.5rem;
	}
	.ed-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		font-family: var(--font-mono, monospace);
		font-size: 0.72rem;
		border: 1px solid var(--line);
		padding: 0.2rem 0.5rem;
		border-radius: var(--radius, 0.25rem);
	}
	.ed-chip button {
		background: none;
		border: none;
		padding: 0;
		color: inherit;
		cursor: pointer;
		min-height: 0;
	}
	.ed-tag-create {
		width: 100%;
		margin-top: 0.4rem;
		text-align: left;
	}
	.ed-taglist {
		list-style: none;
		padding: 0;
		margin: 0.4rem 0 0;
		border: 1px solid var(--line);
		max-height: 10rem;
		overflow-y: auto;
	}
	.ed-taglist li {
		padding: 0.35rem 0.5rem;
		font-family: var(--font-mono, monospace);
		font-size: 0.78rem;
		cursor: pointer;
	}
	.ed-taglist li:hover {
		background: var(--bg);
	}
	.ed-bottom {
		position: sticky;
		bottom: 0;
		z-index: 20;
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 0.5rem 1rem;
		border-top: 1px solid var(--line);
		background: var(--bg);
		font-family: var(--font-mono, monospace);
		font-size: 0.72rem;
		letter-spacing: 0.08em;
		color: var(--muted);
	}
	.ed-bottom-actions {
		display: flex;
		gap: 1rem;
	}
	.ed-bubble {
		position: fixed;
		transform: translate(-50%, calc(-100% - 8px));
		z-index: 50;
		display: flex;
		flex-wrap: wrap;
		gap: 0.2rem;
		padding: 0.3rem;
		background: var(--ink);
		color: var(--bg);
		border-radius: var(--radius, 0.25rem);
		box-shadow: 0 4px 16px rgb(0 0 0 / 0.25);
	}
	.ed-bubble-btn {
		font-family: var(--font-mono, monospace);
		font-size: 0.72rem;
		padding: 0.25rem 0.5rem;
		background: transparent;
		color: var(--bg);
		border: none;
		cursor: pointer;
		min-height: 0;
	}
	.ed-bubble-btn[aria-pressed="true"] {
		text-decoration: underline;
	}
	.ed-link-pop {
		display: flex;
		gap: 0.3rem;
		align-items: center;
		padding-left: 0.3rem;
		border-left: 1px solid rgb(255 255 255 / 0.25);
	}
	.ed-link-pop input {
		font-family: var(--font-mono, monospace);
		font-size: 0.75rem;
		background: var(--bg);
		color: var(--ink);
		border: 1px solid var(--line);
		padding: 0.2rem 0.4rem;
		min-width: 12rem;
	}
	.ed-slash {
		position: fixed;
		z-index: 50;
		width: 17.5rem;
		max-height: 18rem;
		overflow-y: auto;
		background: var(--bg);
		border: 1px solid var(--ink);
		border-radius: var(--radius, 0.25rem);
		padding: 0.25rem;
		box-shadow: 0 10px 28px rgb(0 0 0 / 0.2);
		display: flex;
		flex-direction: column;
	}
	.ed-slash-item {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		text-align: left;
		padding: 0.4rem 0.55rem;
		background: transparent;
		border: none;
		color: var(--ink);
		cursor: pointer;
		min-height: 0;
	}
	.ed-slash-active {
		background: var(--surface, var(--line));
	}
	.ed-slash-title {
		font-family: var(--font-mono, monospace);
		font-size: 0.75rem;
		font-weight: 500;
	}
	.ed-slash-desc {
		font-family: var(--font-mono, monospace);
		font-size: 0.68rem;
		color: var(--muted);
	}
	.ed-dialog {
		border: 1px solid var(--line);
		border-radius: var(--radius, 0.25rem);
		background: var(--bg);
		color: var(--ink);
		padding: 1.25rem;
		width: min(28rem, 92vw);
	}
	.ed-dialog-wide {
		width: min(44rem, 94vw);
	}
	.ed-dialog-form {
		display: flex;
		flex-direction: column;
		gap: 0.85rem;
	}
	.ed-dialog-form h2 {
		margin: 0;
		font-size: 1.15rem;
	}
	.ed-picker-top {
		display: flex;
		gap: 0.5rem;
		align-items: center;
	}
	.ed-picker-search {
		flex: 1;
	}
	.ed-upload-label {
		display: inline-block;
	}
	.ed-thumb-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(7.5rem, 1fr));
		gap: 0.5rem;
		max-height: 16rem;
		overflow-y: auto;
		padding: 0.25rem;
		border: 1px solid var(--line);
	}
	.ed-thumb-card {
		display: flex;
		flex-direction: column;
		padding: 0;
		border: 1px solid var(--line);
		background: var(--surface, var(--bg));
		cursor: pointer;
		overflow: hidden;
		min-height: 0;
	}
	.ed-thumb-card[aria-selected="true"] {
		border: 2px solid var(--ink);
	}
	.ed-thumb-card img {
		width: 100%;
		aspect-ratio: 4 / 3;
		object-fit: cover;
		display: block;
	}
	.ed-thumb-meta {
		font-family: var(--font-mono, monospace);
		font-size: 0.65rem;
		color: var(--muted);
		padding: 0.2rem 0.35rem;
	}
	.ed-picker-fields {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
		gap: 0.5rem;
	}
	.ed-checklist {
		list-style: none;
		padding: 0;
		margin: 0;
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		font-family: var(--font-mono, monospace);
		font-size: 0.82rem;
	}
	.ed-preview-bar {
		display: flex;
		gap: 0.5rem;
		margin-bottom: 1.5rem;
	}
	.ed-preview-article {
		width: 100%;
	}
	.ed-preview-mobile {
		max-width: 390px;
		margin-inline: auto;
		border: 1px solid var(--line);
		padding: 1rem;
	}
	.ed-preview-head {
		margin-bottom: 1.5rem;
	}
	.ed-preview-title {
		font-family: var(--font-display, serif);
		font-size: clamp(2rem, 4.5vw, 3rem);
		margin: 0.35rem 0 0.5rem;
	}
	.ed-preview-lede {
		font-style: italic;
		color: var(--muted);
		font-size: 1.15rem;
		margin: 0 0 0.5rem;
	}
	.ed-preview-cover img {
		width: 100%;
		height: auto;
		margin-bottom: 1.5rem;
	}
	.ed-preview-toc {
		border-left: 2px solid var(--line);
		padding-left: 1rem;
		margin-bottom: 1.5rem;
		font-family: var(--font-mono, monospace);
		font-size: 0.78rem;
	}
	.ed-preview-toc ul {
		list-style: none;
		padding: 0;
		margin: 0.35rem 0 0;
	}
	.ed-visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0 0 0 0);
		white-space: nowrap;
	}
	.ed-focus .ed-top {
		opacity: 0.25;
		transition: opacity 150ms ease;
	}
	.ed-focus .ed-top:hover {
		opacity: 1;
	}
</style>
