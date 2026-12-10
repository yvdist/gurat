// Content-Security-Policy builders (spec 07 §7.1). Pure functions — no env
// access here; the caller resolves the media origin and passes it in.
// Inline `<script>` hashes are computed dynamically per HTML response in
// `src/middleware.ts`, eliminating hash drift on edits or Astro upgrades.

// Astro 7.4.4 dev-only inline scripts (dev-toolbar settings, `astro:only`
// hydration helper, island loader). Pinned hashes, DEV ONLY — production
// stays hash-free except for per-response hashed inline scripts.
const ADMIN_DEV_SCRIPT_HASHES = [
	"sha256-+8GaM4dmbWZ33N3gOIea1mixiJP7H2KgqAfQgo=",
	"sha256-Y8t0ntteBwH+PqGKUyjWW3CAk+BNJKSoQc0xZ68FjhM=",
	"sha256-At4sXbunobuxXv56+YxR7rwL4c3n8ubyPDiI7CIowSo=",
] as const;

// `style-src 'unsafe-inline'` is decided, not open: `CoverImg.astro`
// `style={style}` and `render.ts` `style="background-color:…"` (hex
// validated by `DOMINANT_RE`) cannot be hashed; style cannot execute
// script. Scripts stay hash-only, never `'unsafe-inline'`.
const STYLE_SRC = "style-src 'self' 'unsafe-inline'";

// `MEDIA_BASE_URL` → CSP origin, or `null` (local dev: `'self'` only).
// Never throws: a bad var must degrade images, never the response.
export function mediaOriginFrom(raw: string | null | undefined): string | null {
	if (raw === null || raw === undefined || raw === "") return null;
	try {
		return new URL(raw).origin;
	} catch {
		return null;
	}
}

function base(imgSrc: string, scriptSrc: string): string {
	return [
		`default-src 'self'`,
		`img-src ${imgSrc}`,
		STYLE_SRC,
		`script-src ${scriptSrc}`,
		"frame-ancestors 'none'",
		"base-uri 'none'",
		"form-action 'self'",
	].join("; ");
}

// Public pages: same-origin `/site.js` + per-response hashes of the tiny
// pre-paint inline theme script. JSON-LD (`type="application/ld+json"`) is
// non-executable data, so `script-src` does not apply.
export function publicCsp(
	mediaOrigin: string | null,
	extraHashes: string[] = [],
): string {
	const img = mediaOrigin === null ? "'self'" : `'self' ${mediaOrigin}`;
	const scripts = ["'self'", ...extraHashes.map((h) => `'${h}'`)].join(" ");
	return base(img, scripts);
}

// Admin: `script-src 'self'` plus per-response hashes of the inline scripts
// Astro emits for `client:only` islands (hydration runtime + island loader).
// Those bytes embed hashed chunk URLs, so they change every build — pinned
// hashes can't cover them. Hashing the exact served bytes is as tight as
// pinning (only our own render output is allowed), without
// `'unsafe-inline'`. Pages without islands hash to nothing (today's header).
// In DEV the pinned Astro-internal hashes are additionally allowed.
export function extractInlineScripts(html: string): string[] {
	const bodies: string[] = [];
	// Skip external scripts (`src=`) and non-executable data blocks
	// (`type="application/ld+json"` — `script-src` doesn't apply to them).
	const re =
		/<script(?![^>]*\bsrc\s*=)(?![^>]*type\s*=\s*["']application\/ld\+json["'])[^>]*>([\s\S]*?)<\/script\s*>/gi;
	for (;;) {
		const match = re.exec(html);
		if (match === null) break;
		const body = match[1] ?? "";
		if (body.trim().length === 0) continue;
		bodies.push(body);
	}
	return bodies;
}

/** `sha256-<base64>` of an exact script body, via WebCrypto (async). */
export async function hashScriptBody(body: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(body),
	);
	let bin = "";
	for (const byte of new Uint8Array(digest)) bin += String.fromCharCode(byte);
	return `sha256-${btoa(bin)}`;
}

const ADMIN_DEV_HASHES = ADMIN_DEV_SCRIPT_HASHES.map((h) => `'${h}'`);

/** Admin CSP with caller-supplied per-response script hashes and media origin. */
export function adminCsp(
	isDev = false,
	extraHashes: string[] = [],
	mediaOrigin: string | null = null,
): string {
	const img =
		mediaOrigin === null ? "'self' blob:" : `'self' blob: ${mediaOrigin}`;
	const scripts = ["'self'", ...extraHashes.map((h) => `'${h}'`)];
	if (isDev) scripts.push(...ADMIN_DEV_HASHES);
	return base(img, scripts.join(" "));
}
