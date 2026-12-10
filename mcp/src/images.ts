// Server-side image fetch + resize + persist for the MCP `add-image` tool.
// The model never sends binary: it supplies a public URL on an allowlisted
// host, this module downloads it, derives 960/1600 WebP variants via the
// Images binding, and stores them in R2 + D1 exactly like an admin upload.

import type { ImagesBinding } from "@cloudflare/workers-types";
import type { Db } from "../../src/server/db/client";
import { media } from "../../src/server/db/schema";
import {
	checkVariants,
	type ImageKind,
	MAX_SOURCE_BYTES,
	parseDimensions,
	sniffImageKind,
} from "../../src/server/media/validate";
import type { McpEnv } from "./index";

/** Anti-SSRF: only these public image CDNs may be fetched server-side. */
export const ALLOWED_IMAGE_HOSTS = new Set([
	"picsum.photos",
	"images.unsplash.com",
]);

/** Compact variants only (owner-locked): cheaper CPU/R2 than the admin set. */
const ADD_IMAGE_WIDTHS = [960, 1600] as const;

const FETCH_TIMEOUT_MS = 20_000;
const MAX_REDIRECT_HOPS = 3;

export type AddImageErrorCode =
	| "unallowed-host"
	| "fetch-failed"
	| "bad-mimetype"
	| "too-large"
	| "bad-dimensions"
	| "width-mismatch"
	| "aspect-mismatch"
	| "transform-failed";

export type AddImageResult =
	| { ok: true; value: { id: string } }
	| { ok: false; code: AddImageErrorCode; detail?: string };

/** Loose fetch signature so tests can inject fakes without casts. */
export type ImageFetchFn = (
	url: string,
	init?: RequestInit,
) => Promise<Response>;

export interface ImageDeps {
	fetchFn?: ImageFetchFn;
	transformFn?: (bytes: Uint8Array, width: number) => Promise<Uint8Array>;
}

export interface ResolvedImageDeps {
	fetchFn: ImageFetchFn;
	transformFn: (bytes: Uint8Array, width: number) => Promise<Uint8Array>;
}

export function resolveImageDeps(
	env: McpEnv,
	deps?: ImageDeps,
): ResolvedImageDeps {
	const images = env.IMAGES;
	return {
		fetchFn: deps?.fetchFn ?? fetch,
		transformFn:
			deps?.transformFn ??
			((bytes, width) => defaultTransform(images, bytes, width)),
	};
}

/** Thrown by fetchAllowed; carries the model-facing error code. */
export class ImageFetchError extends Error {
	readonly code: Extract<
		AddImageErrorCode,
		"unallowed-host" | "fetch-failed" | "too-large"
	>;
	readonly detail: string | undefined;

	constructor(
		code: ImageFetchError["code"],
		detail: string | undefined = undefined,
	) {
		super(detail ?? code);
		this.name = "ImageFetchError";
		this.code = code;
		this.detail = detail;
	}
}

function checkAllowed(raw: string): void {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new ImageFetchError(
			"unallowed-host",
			`not a valid URL: ${raw.slice(0, 120)}`,
		);
	}
	if (
		url.protocol !== "https:" ||
		url.port !== "" ||
		!ALLOWED_IMAGE_HOSTS.has(url.hostname)
	) {
		throw new ImageFetchError(
			"unallowed-host",
			`host "${url.hostname}" is not allowlisted`,
		);
	}
}

/**
 * Download an image from an allowlisted host, following same-host-or-not
 * redirects manually (each hop re-validated) up to maxHops. Every failure
 * mode throws ImageFetchError with the model-facing code.
 */
export async function fetchAllowed(
	url: string,
	fetchFn: ImageFetchFn,
	maxHops: number = MAX_REDIRECT_HOPS,
): Promise<Uint8Array> {
	let current = url;
	for (let hop = 0; ; hop += 1) {
		checkAllowed(current);
		let res: Response;
		try {
			res = await fetchFn(current, {
				redirect: "manual",
				signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
			});
		} catch (err) {
			throw new ImageFetchError(
				"fetch-failed",
				err instanceof Error ? err.message : String(err),
			);
		}
		if (
			res.status === 301 ||
			res.status === 302 ||
			res.status === 307 ||
			res.status === 308
		) {
			if (hop >= maxHops) {
				throw new ImageFetchError("fetch-failed", "too many redirects");
			}
			const location = res.headers.get("location");
			if (!location) {
				throw new ImageFetchError(
					"fetch-failed",
					"redirect without a location header",
				);
			}
			try {
				current = new URL(location, current).toString();
			} catch {
				throw new ImageFetchError(
					"fetch-failed",
					`bad redirect location: ${location.slice(0, 120)}`,
				);
			}
			continue;
		}
		if (!res.ok) {
			throw new ImageFetchError(
				"fetch-failed",
				`upstream responded ${res.status}`,
			);
		}
		const bytes = new Uint8Array(await res.arrayBuffer());
		if (bytes.length > MAX_SOURCE_BYTES) {
			throw new ImageFetchError(
				"too-large",
				`source is ${bytes.length} bytes (max ${MAX_SOURCE_BYTES})`,
			);
		}
		return bytes;
	}
}

/** Default resize: Images binding, WebP output, never upscale (scale-down). */
async function defaultTransform(
	images: ImagesBinding,
	bytes: Uint8Array,
	width: number,
): Promise<Uint8Array> {
	// The global ReadableStream here is lib.dom's; the Images binding wants
	// workers-types' nominal ReadableStream. Shapes are identical at
	// runtime — one isolated cast, not `any`.
	const copy = bytes.slice();
	const domStream = new ReadableStream<Uint8Array>({
		start: (controller) => {
			controller.enqueue(copy);
			controller.close();
		},
	});
	const stream = domStream as unknown as Parameters<ImagesBinding["input"]>[0];
	const result = await images
		.input(stream)
		.transform({ width, fit: "scale-down" })
		.output({ format: "image/webp" });
	return new Uint8Array(await result.response().arrayBuffer());
}

const SOURCE_MIME: Record<
	ImageKind,
	"image/jpeg" | "image/png" | "image/webp"
> = {
	jpeg: "image/jpeg",
	png: "image/png",
	webp: "image/webp",
};

/**
 * Fetch an allowlisted image URL, derive the 960/1600 WebP variants, and
 * persist them to R2 + D1. On any failure after the first R2 put, written
 * keys are deleted and no row is inserted (never leave orphan keys).
 * R2/D1 outages throw (500-class); model-actionable failures return codes.
 */
export async function addImage(
	db: Db,
	env: McpEnv,
	input: { imageUrl: string; alt: string },
	deps: ResolvedImageDeps,
): Promise<AddImageResult> {
	let source: Uint8Array;
	try {
		source = await fetchAllowed(input.imageUrl, deps.fetchFn);
	} catch (err) {
		if (err instanceof ImageFetchError) {
			return { ok: false, code: err.code, detail: err.detail };
		}
		throw err;
	}
	const kind = sniffImageKind(source);
	if (kind === null) return { ok: false, code: "bad-mimetype" };
	const dims = parseDimensions(kind, source);
	if (dims === null) return { ok: false, code: "bad-dimensions" };

	const variants: { width: number; bytes: Uint8Array }[] = [];
	try {
		for (const width of ADD_IMAGE_WIDTHS) {
			variants.push({ width, bytes: await deps.transformFn(source, width) });
		}
	} catch (err) {
		return {
			ok: false,
			code: "transform-failed",
			detail: err instanceof Error ? err.message : String(err),
		};
	}

	const checked = checkVariants(
		{
			sourceWidth: dims.width,
			sourceHeight: dims.height,
			sourceBytes: source.length,
			sourceMime: SOURCE_MIME[kind],
			altDefault: input.alt,
			dominantColor: null,
		},
		variants,
	);
	if (!checked.ok) {
		// checkVariants never returns too-many (exactly 2 variants) or
		// bad-meta (meta is constructed valid, never parsed) here.
		if (checked.code === "too-many" || checked.code === "bad-meta") {
			throw new Error(`unexpected variant check: ${checked.code}`);
		}
		return { ok: false, code: checked.code };
	}

	const id = crypto.randomUUID();
	const keys = variants.map((v) => `media/${id}/${v.width}.webp`);
	const keysWritten: string[] = [];
	try {
		for (let i = 0; i < variants.length; i += 1) {
			const key = keys[i];
			const bytes = variants[i]?.bytes;
			if (key === undefined || bytes === undefined) {
				throw new Error("variant/key mismatch");
			}
			await env.MEDIA.put(key, bytes, {
				httpMetadata: {
					contentType: "image/webp",
					cacheControl: "public, max-age=31536000, immutable",
				},
			});
			keysWritten.push(key);
		}
		const totalBytes = variants.reduce((n, v) => n + v.bytes.length, 0);
		await db.insert(media).values({
			id,
			r2KeyPrefix: `media/${id}/`,
			mime: "image/webp",
			width: dims.width,
			height: dims.height,
			bytes: totalBytes,
			altDefault: input.alt,
			dominantColor: null,
			variantsJson: JSON.stringify(
				variants.map((v) => ({
					w: v.width,
					key: `media/${id}/${v.width}.webp`,
					bytes: v.bytes.length,
					mime: "image/webp",
				})),
			),
			createdAt: Date.now(),
		});
	} catch (err) {
		await Promise.allSettled(keysWritten.map((k) => env.MEDIA.delete(k)));
		throw err;
	}
	return { ok: true, value: { id } };
}
