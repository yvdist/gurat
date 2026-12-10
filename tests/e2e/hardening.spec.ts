import { expect, test } from "@playwright/test";

const BASELINE: Record<string, string> = {
	"x-content-type-options": "nosniff",
	"referrer-policy": "strict-origin-when-cross-origin",
	"permissions-policy": "camera=(), microphone=(), geolocation=()",
	"x-frame-options": "DENY",
};

function expectBaseline(headers: Record<string, string>) {
	for (const [name, value] of Object.entries(BASELINE)) {
		expect(headers[name], `header ${name}`).toBe(value);
	}
	expect(headers["x-request-id"], "x-request-id").toMatch(
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
	);
	const csp = headers["content-security-policy"];
	expect(csp, "csp present").toBeTruthy();
	expect(csp).toContain("default-src 'self'");
	expect(csp).toContain("frame-ancestors 'none'");
	expect(csp).toContain("base-uri 'none'");
	expect(csp).toContain("form-action 'self'");
	return csp ?? "";
}

test("public pages carry baseline headers + anti-drift hashed-script CSP", async ({
	request,
}) => {
	for (const path of [
		"/",
		"/writing",
		"/writing/menulis-pelan-di-sudut-internet-sendiri",
		"/about",
		"/tags",
		"/search",
		"/sitemap.xml",
	]) {
		const res = await request.get(path);
		expect(res.status(), `GET ${path}`).toBe(200);
		const csp = expectBaseline(res.headers());
		expect(csp).toContain("script-src 'self'");
		expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
	}
});

test("legacy /id/* routes return 301 redirects to canonical paths", async ({
	request,
}) => {
	const cases: [string, string][] = [
		["/id/", "/"],
		["/id/about", "/about"],
		["/id/writing", "/writing"],
		["/id/tags", "/tags"],
		["/id/feed.xml", "/feed.xml"],
		[
			"/id/writing/menulis-pelan-di-sudut-internet-sendiri",
			"/writing/menulis-pelan-di-sudut-internet-sendiri",
		],
	];
	for (const [from, to] of cases) {
		const res = await request.get(from, { maxRedirects: 0 });
		expect(res.status(), `GET ${from}`).toBe(301);
		expect(res.headers().location).toBe(to);
	}
});

test("healthz returns ok with no-store and noindex", async ({ request }) => {
	const res = await request.get("/healthz");
	expect(res.status()).toBe(200);
	expect(await res.json()).toEqual({ ok: true });
	const headers = res.headers();
	expect(headers["cache-control"]).toBe("no-store");
	expect(headers["x-robots-tag"]).toBe("noindex, nofollow");
	expect(headers["content-type"]).toContain("application/json");
	expectBaseline(headers);
});

test("no page emits a CSP violation and MENU + / theme buttons work", async ({
	page,
}) => {
	const violations: string[] = [];
	page.on("console", (msg) => {
		if (/Content Security Policy/i.test(msg.text())) {
			violations.push(`console: ${msg.text()}`);
		}
	});
	page.on("pageerror", (err) => {
		if (/Content Security Policy/i.test(err.message)) {
			violations.push(`pageerror: ${err.message}`);
		}
	});

	await page.goto("/");
	// Verify MENU + button actually opens the overlay (was broken by CSP drift before)
	const menuBtn = page.locator("[data-menu-open]");
	await menuBtn.click();
	const overlay = page.locator("[data-menu-overlay]");
	await expect(overlay).toBeVisible();
	await page.locator("[data-menu-close]").click();
	await expect(overlay).toBeHidden();

	// Verify DARK theme toggle works
	await page.locator("footer [data-theme-value='dark']").click();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

	for (const path of [
		"/",
		"/writing",
		"/writing/menulis-pelan-di-sudut-internet-sendiri",
		"/about",
		"/tags",
		"/search?q=software",
		"/nonexistent-page",
	]) {
		await page.goto(path);
	}
	expect(violations).toEqual([]);
});
