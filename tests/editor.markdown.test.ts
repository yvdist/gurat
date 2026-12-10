import { describe, expect, it } from "vitest";
import {
	docToMarkdown,
	looksLikeMarkdown,
	markdownToTiptap,
} from "../src/islands/editor/markdown";
import { buildSlashItems, filterSlashItems } from "../src/islands/editor/slash";
import { validateDoc } from "../src/lib/content/schema";

describe("markdown paste & export", () => {
	it("detects markdown syntax vs plain prose", () => {
		expect(looksLikeMarkdown("# Hello world")).toBe(true);
		expect(looksLikeMarkdown("- one\n- two")).toBe(true);
		expect(looksLikeMarkdown("Some **bold** text")).toBe(true);
		expect(looksLikeMarkdown("[link](https://yvdist.com)")).toBe(true);
		expect(looksLikeMarkdown("```ts\nconst x = 1;\n```")).toBe(true);
		expect(looksLikeMarkdown("Just a regular sentence.")).toBe(false);
	});

	it("converts markdown into a schema-valid Gurat Doc", () => {
		const md = [
			"# Heading One",
			"",
			"A paragraph with **bold**, *italic*, `code`, and [a link](https://yvdist.com).",
			"",
			"> A quiet quote",
			"",
			"- First bullet",
			"- Second bullet",
			"",
			"1. Step one",
			"2. Step two",
			"",
			"---",
			"",
			"```ts",
			"const x = 1;",
			"```",
		].join("\n");

		const doc = markdownToTiptap(md);
		const validated = validateDoc(doc);
		expect(validated.content.length).toBeGreaterThanOrEqual(7);
		expect(validated.content[0]?.type).toBe("heading");
	});

	it("exports a Gurat Doc to Markdown with frontmatter", () => {
		const doc = markdownToTiptap("## Section\n\nHello **world**.");
		const out = docToMarkdown(doc, {
			title: "My Essay",
			excerpt: "Short summary",
			slug: "my-essay",
			tags: ["Notes"],
		});
		expect(out).toContain('title: "My Essay"');
		expect(out).toContain('slug: "my-essay"');
		expect(out).toContain("tags: [Notes]");
		expect(out).toContain("## Section");
		expect(out).toContain("Hello **world**.");
	});
});

describe("slash menu items", () => {
	const noop = () => {};
	const items = buildSlashItems({
		openImageDialog: noop,
		setPickerLayout: noop,
		insertHorizontalRule: noop,
		toggleBlockquote: noop,
		toggleHeading: noop,
		toggleBulletList: noop,
		toggleOrderedList: noop,
		toggleCodeBlock: noop,
		insertPullquote: noop,
		insertFootnote: noop,
	});

	it("includes full 14-item command palette", () => {
		expect(items.length).toBe(14);
	});

	it("filters by keyword and description", () => {
		expect(filterSlashItems(items, "h2").map((i) => i.id)).toContain("h2");
		expect(filterSlashItems(items, "code").map((i) => i.id)).toContain(
			"code-block",
		);
		expect(filterSlashItems(items, "pair").map((i) => i.id)).toContain(
			"img-pair",
		);
	});
});
