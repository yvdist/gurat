import { expect, test } from "@playwright/test";

// Reading surface stays featherweight: HTML + CSS <= 50 KB, total JS <= 8 KB
// (tiny pre-paint theme script + self-hosted `/site.js` ~6.5 KB uncompressed / ~2.2 KB gzip).
const HTML_CSS_BUDGET = 50 * 1024;
const JS_BUDGET = 8 * 1024;
const PAGES = [
	"/writing/menulis-pelan-di-sudut-internet-sendiri",
	"/writing",
	"/",
] as const;

for (const path of PAGES) {
	test(`budgets ${path}`, async ({ page }) => {
		const cssBytes: number[] = [];
		const extJsBytes: number[] = [];
		let inlineJsBytes = 0;
		page.on("response", (res) => {
			const url = res.url();
			if (!url.startsWith("http://127.0.0.1:4321")) return;
			if (url.endsWith(".css")) {
				void res.body().then((b) => cssBytes.push(b.length));
			} else if (url.endsWith(".js")) {
				void res.body().then((b) => extJsBytes.push(b.length));
			}
		});
		await page.goto(path);
		const html = await page.content();
		const htmlBytes = Buffer.byteLength(html, "utf8");

		const scripts = await page.locator("script").evaluateAll((els) =>
			els.map((el) => ({
				type: el.getAttribute("type") ?? "",
				src: el.getAttribute("src") ?? "",
				text: el.textContent ?? "",
			})),
		);
		for (const s of scripts) {
			if (s.type === "application/ld+json" || s.src !== "") continue;
			inlineJsBytes += Buffer.byteLength(s.text, "utf8");
		}
		const externalJsSrcs = await page
			.locator('script[src^="/"], script[src^="http://127.0.0.1:4321"]')
			.evaluateAll((els) => els.map((e) => e.getAttribute("src")));
		expect(externalJsSrcs).toEqual(["/site.js"]);

		const cssTotal = cssBytes.reduce((a, b) => a + b, 0);
		const jsTotal = inlineJsBytes + extJsBytes.reduce((a, b) => a + b, 0);
		expect(
			htmlBytes + cssTotal,
			`${path}: HTML (${htmlBytes} B) + CSS (${cssTotal} B) <= 50 KB`,
		).toBeLessThanOrEqual(HTML_CSS_BUDGET);
		expect(
			jsTotal,
			`${path}: total JS (${jsTotal} B) <= 6 KB`,
		).toBeLessThanOrEqual(JS_BUDGET);
	});
}
