import { describe, expect, it } from "vitest";
import {
	adminCsp,
	extractInlineScripts,
	hashScriptBody,
	mediaOriginFrom,
	publicCsp,
} from "../src/server/security/csp";

describe("mediaOriginFrom", () => {
	it("returns null for empty or missing values", () => {
		expect(mediaOriginFrom(null)).toBeNull();
		expect(mediaOriginFrom(undefined)).toBeNull();
		expect(mediaOriginFrom("")).toBeNull();
	});

	it("extracts the origin from an absolute URL", () => {
		expect(mediaOriginFrom("https://media.example.com")).toBe(
			"https://media.example.com",
		);
		expect(mediaOriginFrom("https://media.example.com/some/path")).toBe(
			"https://media.example.com",
		);
	});

	it("never throws on a bad value", () => {
		expect(mediaOriginFrom("not a url")).toBeNull();
		expect(mediaOriginFrom("///")).toBeNull();
	});
});

describe("publicCsp", () => {
	it("is self-only when no media origin is set", () => {
		const csp = publicCsp(null);
		expect(csp).toContain("default-src 'self'");
		expect(csp).toContain("img-src 'self'");
		expect(csp).toContain("frame-ancestors 'none'");
		expect(csp).toContain("base-uri 'none'");
		expect(csp).toContain("form-action 'self'");
		expect(csp).toContain("style-src 'self' 'unsafe-inline'");
		// Never 'unsafe-inline', no data:, no remote hosts.
		expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
		expect(csp).not.toContain("data:");
		expect(csp).not.toContain("https://");
		expect(csp).toContain("script-src 'self'");
	});

	it("appends caller-supplied inline script hashes without unsafe-inline", () => {
		const csp = publicCsp(null, ["sha256-abc123"]);
		expect(csp).toContain("script-src 'self' 'sha256-abc123'");
		expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
	});

	it("appends the media origin to img-src only", () => {
		const csp = publicCsp("https://media.example.com");
		expect(csp).toContain("img-src 'self' https://media.example.com");
		expect(csp).toContain("default-src 'self'");
		expect(csp).not.toMatch(/script-src[^;]*media\.example\.com/);
	});
});
describe("adminCsp", () => {
	it("allows same-origin scripts only in production", () => {
		const csp = adminCsp();
		expect(csp).toContain("script-src 'self'");
		expect(csp).not.toContain("sha256-");
		expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
		expect(csp).toContain("frame-ancestors 'none'");
	});

	it("allows the pinned Astro dev scripts in dev only", () => {
		const csp = adminCsp(true);
		expect(csp).toContain("script-src 'self'");
		expect(csp.match(/sha256-/g)).toHaveLength(3);
		expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
	});

	it("appends caller-supplied hashes without unsafe-inline", () => {
		const csp = adminCsp(false, ["sha256-abc123"]);
		expect(csp).toContain("script-src 'self' 'sha256-abc123'");
		expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
	});

	it("appends the media origin to img-src when configured", () => {
		const csp = adminCsp(false, [], "https://gurat-media.yvdist.com");
		expect(csp).toContain(
			"img-src 'self' blob: https://gurat-media.yvdist.com",
		);
		expect(csp).toContain("script-src 'self'");
		expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
	});
});

describe("extractInlineScripts + hashScriptBody", () => {
	it("skips external scripts, empty blocks, and JSON-LD", () => {
		const html = [
			'<script src="/external.js" defer></script>',
			'<script type="application/ld+json">{"a":1}</script>',
			"<script>   </script>",
			"<script>console.log(1)</script>",
			'<script type="module">import x from "y"</script>',
		].join("\n");
		expect(extractInlineScripts(html)).toEqual([
			"console.log(1)",
			'import x from "y"',
		]);
	});

	it("hashes exact bytes verifiable by WebCrypto", async () => {
		const hash = await hashScriptBody("console.log(1)");
		expect(hash).toMatch(/^sha256-[A-Za-z0-9+/=]+$/);
		// Stable: same input, same hash.
		expect(await hashScriptBody("console.log(1)")).toBe(hash);
		expect(await hashScriptBody("console.log(2)")).not.toBe(hash);
	});
});
