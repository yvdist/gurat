import type {
	Block,
	Doc,
	Inline,
	ListItem,
	Mark,
} from "../../lib/content/schema";

/** Heuristic check: does pasted plain text look like Markdown? */
export function looksLikeMarkdown(text: string): boolean {
	const trimmed = text.trim();
	if (trimmed === "") return false;
	return (
		/^#{1,6}\s+\S/m.test(trimmed) ||
		/^>\s+\S/m.test(trimmed) ||
		/^[-*+]\s+\S/m.test(trimmed) ||
		/^\d+\.\s+\S/m.test(trimmed) ||
		/^```/m.test(trimmed) ||
		/^---+\s*$/m.test(trimmed) ||
		/\*\*[^*\n]+\*\*/.test(trimmed) ||
		/\[[^\]\n]+\]\((https?:\/\/|\/|mailto:)[^)\s]+\)/.test(trimmed)
	);
}

function parseInline(raw: string): Inline[] {
	const out: Inline[] = [];
	// Tokenize **bold**, *italic*, `code`, and [label](href) sequentially.
	const tokenRe =
		/(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\))/g;
	let last = 0;
	for (;;) {
		const m = tokenRe.exec(raw);
		if (!m) break;
		if (m.index > last) {
			out.push({ type: "text", text: raw.slice(last, m.index) });
		}
		const tok = m[0];
		if (tok.startsWith("**") && tok.endsWith("**")) {
			out.push({
				type: "text",
				text: tok.slice(2, -2),
				marks: [{ type: "bold" }],
			});
		} else if (tok.startsWith("*") && tok.endsWith("*")) {
			out.push({
				type: "text",
				text: tok.slice(1, -1),
				marks: [{ type: "italic" }],
			});
		} else if (tok.startsWith("`") && tok.endsWith("`")) {
			out.push({
				type: "text",
				text: tok.slice(1, -1),
				marks: [{ type: "code" }],
			});
		} else if (tok.startsWith("[")) {
			const lm = /^\[([^\]\n]+)\]\(([^)\s]+)\)$/.exec(tok);
			if (lm) {
				const href = lm[2] ?? "";
				const safe =
					href.startsWith("http://") ||
					href.startsWith("https://") ||
					href.startsWith("mailto:") ||
					(href.startsWith("/") && !href.startsWith("//"));
				if (safe) {
					out.push({
						type: "text",
						text: lm[1] ?? tok,
						marks: [{ type: "link", attrs: { href } }],
					});
				} else {
					out.push({ type: "text", text: tok });
				}
			} else {
				out.push({ type: "text", text: tok });
			}
		}
		last = m.index + tok.length;
	}
	if (last < raw.length) {
		out.push({ type: "text", text: raw.slice(last) });
	}
	return out;
}

/** Convert Markdown text into a Gurat-schema-valid `Doc`. */
export function markdownToTiptap(md: string): Doc {
	const lines = md.replaceAll("\r\n", "\n").split("\n");
	const content: Block[] = [];
	let i = 0;

	while (i < lines.length) {
		const line = lines[i] ?? "";
		const trimmed = line.trim();

		if (trimmed === "") {
			i++;
			continue;
		}

		// Fenced code block
		const fence = /^```([a-zA-Z0-9_-]*)\s*$/.exec(trimmed);
		if (fence) {
			const lang = fence[1] ?? "";
			const codeLines: string[] = [];
			i++;
			while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
				codeLines.push(lines[i] ?? "");
				i++;
			}
			i++; // skip closing ```
			const codeText = codeLines.join("\n");
			content.push({
				type: "codeBlock",
				attrs: { language: lang },
				...(codeText ? { content: [{ type: "text", text: codeText }] } : {}),
			});
			continue;
		}

		// Horizontal rule
		if (/^(?:---+|___+|\*\*\*+)\s*$/.test(trimmed)) {
			content.push({ type: "horizontalRule" });
			i++;
			continue;
		}

		// Heading (# -> H2, ## -> H2, ### -> H3, ####+ -> H4)
		const heading = /^(#{1,6})\s+(.+)$/.exec(trimmed);
		if (heading) {
			const hashes = heading[1]?.length ?? 2;
			const level: 2 | 3 | 4 = hashes <= 2 ? 2 : hashes === 3 ? 3 : 4;
			const inline = parseInline(heading[2]?.trim() ?? "");
			content.push({
				type: "heading",
				attrs: { level },
				...(inline.length > 0 ? { content: inline } : {}),
			});
			i++;
			continue;
		}

		// Blockquote
		if (trimmed.startsWith(">")) {
			const quoteLines: string[] = [];
			while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
				quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
				i++;
			}
			const inline = parseInline(quoteLines.join(" ").trim());
			content.push({
				type: "blockquote",
				content: [
					{
						type: "paragraph",
						...(inline.length > 0 ? { content: inline } : {}),
					},
				],
			});
			continue;
		}

		// Bullet list
		if (/^[-*+]\s+/.test(trimmed)) {
			const items: ListItem[] = [];
			while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i] ?? "")) {
				const itemText = (lines[i] ?? "").trim().replace(/^[-*+]\s+/, "");
				const inline = parseInline(itemText);
				items.push({
					type: "listItem",
					content: [
						{
							type: "paragraph",
							...(inline.length > 0 ? { content: inline } : {}),
						},
					],
				});
				i++;
			}
			content.push({ type: "bulletList", content: items });
			continue;
		}

		// Ordered list
		if (/^\d+\.\s+/.test(trimmed)) {
			const items: ListItem[] = [];
			while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i] ?? "")) {
				const itemText = (lines[i] ?? "").trim().replace(/^\d+\.\s+/, "");
				const inline = parseInline(itemText);
				items.push({
					type: "listItem",
					content: [
						{
							type: "paragraph",
							...(inline.length > 0 ? { content: inline } : {}),
						},
					],
				});
				i++;
			}
			content.push({ type: "orderedList", content: items });
			continue;
		}

		// Paragraph: accumulate until blank line or block starter
		const paraLines: string[] = [];
		while (i < lines.length) {
			const cur = lines[i] ?? "";
			const ct = cur.trim();
			if (
				ct === "" ||
				ct.startsWith("```") ||
				ct.startsWith(">") ||
				/^#{1,6}\s+/.test(ct) ||
				/^[-*+]\s+/.test(ct) ||
				/^\d+\.\s+/.test(ct) ||
				/^(?:---+|___+|\*\*\*+)\s*$/.test(ct)
			) {
				break;
			}
			paraLines.push(ct);
			i++;
		}
		const inline = parseInline(paraLines.join(" "));
		content.push({
			type: "paragraph",
			...(inline.length > 0 ? { content: inline } : {}),
		});
	}

	if (content.length === 0) {
		content.push({ type: "paragraph" });
	}
	return { type: "doc", content };
}

function applyMarksMd(text: string, marks?: Mark[]): string {
	if (!marks || marks.length === 0) return text;
	let out = text;
	for (const m of marks) {
		if (m.type === "code") out = `\`${out}\``;
		else if (m.type === "bold") out = `**${out}**`;
		else if (m.type === "italic") out = `*${out}*`;
		else if (m.type === "link") out = `[${out}](${m.attrs.href})`;
	}
	return out;
}

function inlineToMd(inline?: Inline[]): string {
	if (!inline) return "";
	return inline
		.map((n) =>
			n.type === "hardBreak" ? "  \n" : applyMarksMd(n.text, n.marks),
		)
		.join("");
}

function blocksToMd(blocks: Block[]): string {
	return blocks
		.map((b) => {
			switch (b.type) {
				case "paragraph":
					return inlineToMd(b.content);
				case "heading":
					return `${"#".repeat(b.attrs.level)} ${inlineToMd(b.content)}`;
				case "blockquote":
				case "pullquote":
					return blocksToMd(b.content)
						.split("\n")
						.map((l) => `> ${l}`)
						.join("\n");
				case "bulletList":
					return b.content
						.map((it) => `- ${blocksToMd(it.content)}`)
						.join("\n");
				case "orderedList":
					return b.content
						.map((it, idx) => `${idx + 1}. ${blocksToMd(it.content)}`)
						.join("\n");
				case "codeBlock": {
					const code = (b.content ?? []).map((t) => t.text).join("");
					return `\`\`\`${b.attrs.language}\n${code}\n\`\`\``;
				}
				case "horizontalRule":
					return "---";
				case "figure": {
					const cap = b.attrs.caption ? ` "${b.attrs.caption}"` : "";
					return `![${b.attrs.alt}](media:${b.attrs.mediaId}${cap})`;
				}
				case "footnote":
					return `[^note]: ${blocksToMd(b.content)}`;
				default:
					return "";
			}
		})
		.join("\n\n");
}

/** Export a post + Gurat `Doc` as clean Markdown with YAML frontmatter. */
export function docToMarkdown(
	doc: Doc,
	meta: { title: string; excerpt: string; slug: string; tags: string[] },
): string {
	const esc = (s: string) => s.replaceAll('"', '\\"');
	const fm = [
		"---",
		`title: "${esc(meta.title)}"`,
		`slug: "${esc(meta.slug)}"`,
		...(meta.excerpt ? [`excerpt: "${esc(meta.excerpt)}"`] : []),
		...(meta.tags.length > 0 ? [`tags: [${meta.tags.join(", ")}]`] : []),
		"---",
	].join("\n");
	return `${fm}\n\n${blocksToMd(doc.content)}\n`;
}
