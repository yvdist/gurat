import type { Editor } from "@tiptap/core";

export interface SlashItem {
	id: string;
	label: string;
	description: string;
	keywords: string;
	group: "Text" | "Media" | "Blocks";
	run: () => void;
}

export interface SlashCallbacks {
	openImageDialog: (mode: "insert" | "cover" | "pair") => void;
	setPickerLayout: (layout: string) => void;
	insertHorizontalRule: () => void;
	toggleBlockquote: () => void;
	toggleHeading: (level: 2 | 3 | 4) => void;
	toggleBulletList: () => void;
	toggleOrderedList: () => void;
	toggleCodeBlock: () => void;
	insertPullquote: () => void;
	insertFootnote: () => void;
}

export function buildSlashItems(cb: SlashCallbacks): SlashItem[] {
	return [
		{
			id: "h2",
			label: "Heading 2",
			description: "Major section heading",
			keywords: "h2 title section",
			group: "Text",
			run: () => cb.toggleHeading(2),
		},
		{
			id: "h3",
			label: "Heading 3",
			description: "Subsection heading",
			keywords: "h3 subtitle",
			group: "Text",
			run: () => cb.toggleHeading(3),
		},
		{
			id: "h4",
			label: "Heading 4",
			description: "Small heading",
			keywords: "h4 minor",
			group: "Text",
			run: () => cb.toggleHeading(4),
		},
		{
			id: "bullet-list",
			label: "Bullet List",
			description: "Unordered list items",
			keywords: "ul list bullet",
			group: "Text",
			run: () => cb.toggleBulletList(),
		},
		{
			id: "ordered-list",
			label: "Numbered List",
			description: "Ordered 1, 2, 3 list",
			keywords: "ol list number ordered",
			group: "Text",
			run: () => cb.toggleOrderedList(),
		},
		{
			id: "quote",
			label: "Quote",
			description: "Standard indented blockquote",
			keywords: "blockquote citation",
			group: "Blocks",
			run: () => cb.toggleBlockquote(),
		},
		{
			id: "pullquote",
			label: "Pullquote",
			description: "Centered editorial callout quote",
			keywords: "pullquote callout highlight",
			group: "Blocks",
			run: () => cb.insertPullquote(),
		},
		{
			id: "code-block",
			label: "Code Block",
			description: "Monospace code snippet",
			keywords: "code pre snippet",
			group: "Blocks",
			run: () => cb.toggleCodeBlock(),
		},
		{
			id: "divider",
			label: "Divider · gurat line",
			description: "Subtle horizontal rule",
			keywords: "hr line rule separator",
			group: "Blocks",
			run: () => cb.insertHorizontalRule(),
		},
		{
			id: "footnote",
			label: "Footnote",
			description: "Numbered sidenote / footnote block",
			keywords: "fn sidenote note",
			group: "Blocks",
			run: () => cb.insertFootnote(),
		},
		{
			id: "img-inline",
			label: "Image · inline",
			description: "Single photo at article measure",
			keywords: "img photo picture inline",
			group: "Media",
			run: () => cb.openImageDialog("insert"),
		},
		{
			id: "img-wide",
			label: "Image · wide",
			description: "Wider editorial photo frame",
			keywords: "img photo wide",
			group: "Media",
			run: () => {
				cb.openImageDialog("insert");
				cb.setPickerLayout("wide");
			},
		},
		{
			id: "img-full",
			label: "Image · full-bleed",
			description: "Edge-to-edge full viewport photo",
			keywords: "img photo full bleed",
			group: "Media",
			run: () => {
				cb.openImageDialog("insert");
				cb.setPickerLayout("full");
			},
		},
		{
			id: "img-pair",
			label: "Image · pair",
			description: "Side-by-side 2-up photos",
			keywords: "img photo pair diptych two",
			group: "Media",
			run: () => cb.openImageDialog("pair"),
		},
	];
}

export function filterSlashItems(
	items: SlashItem[],
	query: string,
): SlashItem[] {
	const q = query.trim().toLowerCase();
	if (q === "") return items;
	return items.filter(
		(item) =>
			item.label.toLowerCase().includes(q) ||
			item.description.toLowerCase().includes(q) ||
			item.keywords.toLowerCase().includes(q),
	);
}

export function deleteSlashText(
	editor: Editor | null,
	slashFrom: number,
): void {
	if (!editor) return;
	try {
		const to = editor.state.selection.from;
		if (to <= slashFrom) return;
		const raw = editor.state.doc.textBetween(slashFrom, to, " ");
		if (!raw.startsWith("/")) return;
		editor.chain().focus().deleteRange({ from: slashFrom, to }).run();
	} catch {
		/* selection already moved; insert anyway */
	}
}

export function pickSlashItem(
	editor: Editor | null,
	item: SlashItem,
	slashFrom: number,
	onDone: () => void,
): void {
	deleteSlashText(editor, slashFrom);
	onDone();
	editor?.chain().focus().run();
	item.run();
}

/** Recompute the query from the editor text; returns `"close"` when the
 * menu should dismiss, else the new query string. */
export function slashQueryAfterEdit(
	editor: Editor | null,
	slashFrom: number,
): { close: true } | { close: false; query: string } {
	if (!editor) return { close: true };
	try {
		const to = editor.state.selection.from;
		if (to <= slashFrom) return { close: true };
		const text = editor.state.doc.textBetween(slashFrom + 1, to, " ");
		if (text.includes(" ") || text.includes("\n")) return { close: true };
		return { close: false, query: text };
	} catch {
		return { close: true };
	}
}
