// Starter content seed for Gurat (`--local` or `--remote`).
// Downloads curated editorial photographs (1600×1000), derives 480/960/1600
// WebP variants via sharp, uploads them to R2 (`gurat-media`), and populates
// D1 with 4 clean tags, 5 authentic essays (3 Bahasa Indonesia + 2 English) in
// Yudistira Eka Pratama's voice, FTS5 search rows, and default `site_settings`.
//
// Idempotent: deterministic IDs + INSERT OR REPLACE, safe to re-run.
// Usage:
//   pnpm db:seed:starter:local
//   pnpm db:seed:starter:remote

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { renderDoc } from "../src/lib/content/render";
import type { Doc } from "../src/lib/content/schema";
import type { Media } from "../src/server/db/schema";
import { DEFAULT_SITE_PROFILE } from "../src/server/db/settings";

const isRemote = process.argv.includes("--remote");
const targetFlag = isRemote ? "--remote" : "--local";
const BUCKET = "gurat-media";
const DB_NAME = "gurat";
const SOURCE_W = 1600;
const SOURCE_H = 1000;
const WIDTHS = [480, 960, 1600] as const;
const QUALITY = 82;

interface SharpInstance {
	resize(w: number, h: number, opts?: Record<string, unknown>): SharpInstance;
	jpeg(opts?: Record<string, unknown>): SharpInstance;
	webp(opts?: Record<string, unknown>): SharpInstance;
	raw(): SharpInstance;
	toBuffer(): Promise<Buffer>;
	toBuffer(
		opts: Record<string, unknown>,
	): Promise<{ data: Buffer; info: Record<string, unknown> }>;
}

type SharpLib = (
	input: Uint8Array | Buffer | { create: Record<string, unknown> },
) => SharpInstance;

function loadSharp(): SharpLib {
	try {
		return createRequire(import.meta.url)("sharp");
	} catch {}
	const { readdirSync, existsSync } = require("node:fs");
	const store = new URL("../node_modules/.pnpm/", import.meta.url);
	for (const entry of readdirSync(store)) {
		if (!entry.startsWith("sharp@")) continue;
		const candidate = new URL(`${entry}/node_modules/sharp/`, store);
		try {
			if (existsSync(candidate))
				return createRequire(import.meta.url)(candidate.href);
		} catch {}
	}
	throw new Error("sharp not found in node_modules");
}

interface PhotoSpec {
	id: string;
	seed: string;
	alt: string;
	url: string;
}

const PHOTOS: PhotoSpec[] = [
	{
		id: "starter-media-desk",
		seed: "gurat-desk-morning",
		alt: "Morning sunlight falling across a quiet wooden writing desk and notebook",
		url: "https://images.unsplash.com/photo-1455390582262-044cdead277a?auto=format&fit=crop&w=1600&h=1000&q=85",
	},
	{
		id: "starter-media-window",
		seed: "gurat-window-light",
		alt: "Minimalist architectural interior with soft daylight through a tall window",
		url: "https://images.unsplash.com/photo-1497366216548-37526070297c?auto=format&fit=crop&w=1600&h=1000&q=85",
	},
	{
		id: "starter-media-books",
		seed: "gurat-books-coffee",
		alt: "Open paperback book resting beside a ceramic cup on a calm table",
		url: "https://images.unsplash.com/photo-1512820790803-83ca734da794?auto=format&fit=crop&w=1600&h=1000&q=85",
	},
	{
		id: "starter-media-craft-1",
		seed: "gurat-craft-type",
		alt: "Close-up of clean paper pages and ink typography in natural light",
		url: "https://images.unsplash.com/photo-1456324504439-367cee3b3c32?auto=format&fit=crop&w=1600&h=1000&q=85",
	},
	{
		id: "starter-media-craft-2",
		seed: "gurat-craft-tools",
		alt: "Simple everyday tools arranged neatly on a monochrome surface",
		url: "https://images.unsplash.com/photo-1507842217343-583bb7270b66?auto=format&fit=crop&w=1600&h=1000&q=85",
	},
	{
		id: "starter-media-stillness",
		seed: "gurat-stillness-trees",
		alt: "Quiet morning mist over dark silhouettes of trees and hills",
		url: "https://images.unsplash.com/photo-1470071459604-3b5ec3a7fe05?auto=format&fit=crop&w=1600&h=1000&q=85",
	},
];

async function fetchImage(spec: PhotoSpec): Promise<Uint8Array> {
	const candidates = [
		spec.url,
		`https://picsum.photos/seed/${spec.seed}/${SOURCE_W}/${SOURCE_H}`,
	];
	for (const url of candidates) {
		for (let i = 0; i < 2; i++) {
			try {
				const res = await fetch(url);
				if (!res.ok) continue;
				const buf = new Uint8Array(await res.arrayBuffer());
				if (buf.byteLength > 5000) return buf;
			} catch {}
		}
	}
	throw new Error(`Could not download image for ${spec.id}`);
}

async function dominantColor(
	sharp: SharpLib,
	source: Uint8Array,
): Promise<string> {
	const { data } = await sharp(source)
		.resize(8, 8, { fit: "fill" })
		.raw()
		.toBuffer({ resolveWithObject: true });
	let r = 0;
	let g = 0;
	let b = 0;
	const n = data.length / 3;
	for (let i = 0; i < data.length; i += 3) {
		r += data[i] ?? 0;
		g += data[i + 1] ?? 0;
		b += data[i + 2] ?? 0;
	}
	const hex = (v: number) =>
		Math.round(v / n)
			.toString(16)
			.padStart(2, "0");
	return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function sqlStr(v: string | null): string {
	if (v === null) return "NULL";
	return `'${v.replaceAll("'", "''")}'`;
}

function runWrangler(args: string[]): void {
	const wranglerBin = join(
		process.cwd(),
		"node_modules",
		"wrangler",
		"bin",
		"wrangler.js",
	);
	execFileSync(process.execPath, [wranglerBin, ...args], {
		stdio: "inherit",
	});
}

const sharp = loadSharp();
const tmpDir = join(process.cwd(), ".tmp-starter-seed");
mkdirSync(tmpDir, { recursive: true });

console.log(`Seeding Gurat starter content (${targetFlag})...`);

const now = Date.now();
const DAY = 24 * 60 * 60 * 1000;
const mediaMap = new Map<string, Media>();
const sqlLines: string[] = [];

try {
	for (const spec of PHOTOS) {
		console.log(`Processing ${spec.id}...`);
		const source = await fetchImage(spec);
		const dominant = await dominantColor(sharp, source);
		const prefix = `media/${spec.id}`;
		const variants: {
			w: number;
			h: number;
			key: string;
			bytes: number;
		}[] = [];
		let totalBytes = 0;

		for (const w of WIDTHS) {
			const h = Math.round((w * SOURCE_H) / SOURCE_W);
			const buf = await sharp(source)
				.resize(w, h, { fit: "cover" })
				.webp({ quality: QUALITY })
				.toBuffer();
			const key = `${prefix}/${w}.webp`;
			const filePath = join(tmpDir, `${spec.id}-${w}.webp`);
			writeFileSync(filePath, buf);
			runWrangler([
				"r2",
				"object",
				"put",
				`${BUCKET}/${key}`,
				"--file",
				filePath,
				"--content-type",
				"image/webp",
				targetFlag,
			]);
			variants.push({ w, h, key, bytes: buf.byteLength });
			totalBytes += buf.byteLength;
		}

		const m: Media = {
			id: spec.id,
			r2KeyPrefix: prefix,
			mime: "image/webp",
			width: SOURCE_W,
			height: SOURCE_H,
			bytes: totalBytes,
			altDefault: spec.alt,
			dominantColor: dominant,
			variantsJson: JSON.stringify(variants),
			createdAt: now,
		};
		mediaMap.set(m.id, m);

		sqlLines.push(
			`INSERT OR REPLACE INTO media (id, r2_key_prefix, mime, width, height, bytes, alt_default, dominant_color, variants_json, created_at) VALUES (${sqlStr(m.id)}, ${sqlStr(m.r2KeyPrefix)}, ${sqlStr(m.mime)}, ${m.width}, ${m.height}, ${m.bytes}, ${sqlStr(m.altDefault)}, ${sqlStr(m.dominantColor)}, ${sqlStr(m.variantsJson)}, ${m.createdAt});`,
		);
	}

	const TAGS = [
		{ id: "starter-tag-notes", slug: "notes", label: "Notes" },
		{ id: "starter-tag-software", slug: "software", label: "Software" },
		{ id: "starter-tag-craft", slug: "craft", label: "Craft" },
		{ id: "starter-tag-life", slug: "life", label: "Life" },
	];

	for (const t of TAGS) {
		sqlLines.push(
			`INSERT OR REPLACE INTO tags (id, slug, label_en, label_id) VALUES (${sqlStr(t.id)}, ${sqlStr(t.slug)}, ${sqlStr(t.label)}, ${sqlStr(t.label)});`,
		);
	}

	interface StarterPost {
		id: string;
		slug: string;
		title: string;
		excerpt: string;
		featured: number;
		publishedAt: number;
		coverMediaId: string;
		tagId: string;
		doc: Doc;
	}

	const POSTS: StarterPost[] = [
		{
			id: "starter-post-01",
			slug: "menulis-pelan-di-sudut-internet-sendiri",
			title: "Menulis Pelan di Sudut Internet Sendiri",
			excerpt:
				"Kenapa saya membangun Gurat: ruang kecil untuk menaruh pikiran tanpa algoritma, tanpa jadwal, dan tanpa harus memilih satu bahasa saja.",
			featured: 1,
			publishedAt: now - 1 * DAY,
			coverMediaId: "starter-media-desk",
			tagId: "starter-tag-notes",
			doc: {
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "Sebagian besar ruang menulis di internet hari ini dibangun untuk kecepatan. Kita diminta merangkum pikiran menjadi utas pendek, mengejar metrik impresi, atau menyesuaikan nada tulisan agar ramah terhadap algoritma rekomendasi.",
							},
						],
					},
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "Padahal ada jenis pikiran yang baru muncul ketika kita menulis pelan—tanpa penonton yang berisik di belakang bahu. Gurat saya buat persis untuk kebutuhan itu: sebuah buku catatan pribadi yang kebetulan bisa dibuka lewat peramban.",
							},
						],
					},
					{
						type: "heading",
						attrs: { level: 2 },
						content: [{ type: "text", text: "Bebas dari kotak bahasa" }],
					},
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "Ada hal-hal yang paling jujur diucapkan dalam Bahasa Indonesia, terutama ketika menyentuh keseharian, ingatan, dan rasa. Di sisi lain, ada catatan teknis tentang perangkat lunak yang lebih natural mengalir dalam Bahasa Inggris. Memaksa setiap tulisan harus punya versi terjemahan justru membuat ide berhenti sebelum sempat ditulis.",
							},
						],
					},
					{
						type: "pullquote",
						content: [
							{
								type: "paragraph",
								content: [
									{
										type: "text",
										text: "Tulisan yang baik lahir saat alatnya terasa transparan—tidak menghalangi pikiran yang sedang mencari bentuk.",
									},
								],
							},
						],
					},
					{
						type: "figure",
						attrs: {
							mediaId: "starter-media-desk",
							alt: "Morning sunlight falling across a quiet wooden writing desk and notebook",
							caption: "Sudut paling sederhana untuk memulai satu paragraf.",
							layout: "wide",
						},
					},
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "Mulai hari ini, tidak ada lagi sekat bahasa di sini. Halaman ini akan terisi pelan oleh catatan-catatan yang memang ingin saya simpan—baik untuk diri sendiri di masa depan, maupun untuk siapa pun yang kebetulan mampir.",
							},
						],
					},
				],
			},
		},
		{
			id: "starter-post-02",
			slug: "building-software-that-stays-quiet",
			title: "Building Software That Stays Quiet",
			excerpt:
				"On choosing plain primitives, small architectures, and resisting the urge to over-engineer personal tools.",
			featured: 0,
			publishedAt: now - 4 * DAY,
			coverMediaId: "starter-media-window",
			tagId: "starter-tag-software",
			doc: {
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "When you build software for yourself, you discover very quickly which abstractions earn their keep and which ones only exist to look impressive in a diagram.",
							},
						],
					},
					{
						type: "heading",
						attrs: { level: 2 },
						content: [{ type: "text", text: "Fewer moving parts" }],
					},
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "Gurat runs on Astro SSR, a single SQLite database on Cloudflare D1, and static image variants in R2. There is no background queue farm, no client-side hydration bundle on reading pages, and no sprawling state synchronization layer.",
							},
						],
					},
					{
						type: "codeBlock",
						attrs: { language: "ts" },
						content: [
							{
								type: "text",
								text: "// One visibility rule, enforced at the repository boundary\nexport function visibilityFilter(now: number) {\n  return and(eq(posts.status, 'published'), lte(posts.publishedAt, now));\n}",
							},
						],
					},
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "Keeping the surface small means you can return to a codebase six months later and still understand every line within ten minutes. That kind of calm is worth more than any trendy framework feature.",
							},
						],
					},
					{
						type: "footnote",
						content: [
							{
								type: "paragraph",
								content: [
									{
										type: "text",
										text: "Pre-rendering ProseMirror JSON to sanitized HTML once on save keeps public page latency consistently low.",
									},
								],
							},
						],
					},
				],
			},
		},
		{
			id: "starter-post-03",
			slug: "catatan-tentang-kebiasaan-membaca",
			title: "Catatan tentang Kebiasaan Membaca Tanpa Terburu-buru",
			excerpt:
				"Mengapa membaca satu buku pelan selama sebulan sering meninggalkan jejak lebih dalam daripada mengejar target tahunan.",
			featured: 0,
			publishedAt: now - 8 * DAY,
			coverMediaId: "starter-media-books",
			tagId: "starter-tag-notes",
			doc: {
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "Dulu saya sempat terjebak menghitung berapa banyak buku yang selesai dibaca dalam setahun. Angka itu terasa memuaskan di awal, tetapi anehnya isi buku-bukunya justru cepat menguap.",
							},
						],
					},
					{
						type: "heading",
						attrs: { level: 2 },
						content: [{ type: "text", text: "Memberi ruang untuk mengendap" }],
					},
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "Sekarang saya lebih senang berhenti di tengah bab, melipat kecil sudut halaman, atau menuliskan satu kalimat tanggapan di pinggir kertas. Membaca menjadi percakapan dua arah, bukan perlombaan menuju halaman terakhir.",
							},
						],
					},
					{
						type: "figure",
						attrs: {
							mediaId: "starter-media-books",
							alt: "Open paperback book resting beside a ceramic cup on a calm table",
							caption: "Satu bab di pagi hari sebelum membuka editor kode.",
							layout: "inline",
						},
					},
					{
						type: "blockquote",
						content: [
							{
								type: "paragraph",
								content: [
									{
										type: "text",
										text: "Buku yang bagus tidak meminta kita cepat selesai; ia meminta kita berhenti sejenak dan berpikir ulang.",
									},
								],
							},
						],
					},
				],
			},
		},
		{
			id: "starter-post-04",
			slug: "on-craft-defaults-and-quiet-details",
			title: "On Craft, Defaults, and the Things Nobody Notices",
			excerpt:
				"Good software feels natural not because of flashy animations, but because dozens of small defaults respect your attention.",
			featured: 0,
			publishedAt: now - 12 * DAY,
			coverMediaId: "starter-media-craft-1",
			tagId: "starter-tag-craft",
			doc: {
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "Most people cannot name why a page feels calm to read, or why an editor makes them want to write. Yet they feel the difference within five seconds of opening it.",
							},
						],
					},
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "Usually it comes down to restraint: line length capped around 68 characters, honest contrast, generous margins, and controls that stay out of your way until the exact moment you reach for them.",
							},
						],
					},
					{
						type: "figure",
						attrs: {
							mediaId: "starter-media-craft-1",
							alt: "Close-up of clean paper pages and ink typography in natural light",
							caption: "Paper rhythm translated to pixels.",
							layout: "pair",
						},
					},
					{
						type: "figure",
						attrs: {
							mediaId: "starter-media-craft-2",
							alt: "Simple everyday tools arranged neatly on a monochrome surface",
							caption: "Everything within reach, nothing superfluous.",
							layout: "pair",
						},
					},
					{
						type: "heading",
						attrs: { level: 2 },
						content: [{ type: "text", text: "Defaults are silent teachers" }],
					},
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "When pressing Enter from a title smoothly lands your cursor in the subtitle, or when pasting Markdown turns cleanly into structured blocks, you stop thinking about the tool and stay inside the thought.",
							},
						],
					},
				],
			},
		},
		{
			id: "starter-post-05",
			slug: "ruang-sunyi-di-antara-pekerjaan",
			title: "Ruang Sunyi di Antara Pekerjaan dan Pikiran",
			excerpt:
				"Menjauh sebentar dari layar membantu kita membedakan mana hal yang benar-benar mendesak dan mana yang hanya kebisingan.",
			featured: 0,
			publishedAt: now - 17 * DAY,
			coverMediaId: "starter-media-stillness",
			tagId: "starter-tag-life",
			doc: {
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "Ada kebiasaan aneh di dunia kerja modern: setiap jeda kosong langsung kita isi dengan layar lain. Selesai menutup laptop, tangan otomatis meraih ponsel.",
							},
						],
					},
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "Padahal pikiran butuh ruang transisi—beberapa belas menit berjalan tanpa suara notifikasi, melihat cahaya pagi berubah di dinding, atau sekadar duduk tanpa agenda apa-apa.",
							},
						],
					},
					{
						type: "figure",
						attrs: {
							mediaId: "starter-media-stillness",
							alt: "Quiet morning mist over dark silhouettes of trees and hills",
							caption: "Jeda singkat sebelum hari mulai ramai.",
							layout: "full",
						},
					},
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "Dari jeda-jeda kecil seperti itulah biasanya muncul kejernihan: keputusan mana yang sebenarnya sederhana, dan masalah mana yang ternyata tidak perlu dipikirkan terlalu jauh.",
							},
						],
					},
				],
			},
		},
	];

	for (const p of POSTS) {
		const rendered = renderDoc(p.doc, {
			locale: "en",
			media: mediaMap,
			baseUrl: "",
			coverMediaId: p.coverMediaId,
		});
		const contentJson = JSON.stringify(p.doc);
		const tocJson = JSON.stringify(rendered.toc);

		sqlLines.push(
			`INSERT OR REPLACE INTO posts (id, locale, translation_group_id, slug, title, excerpt, status, published_at, content_json, content_html, toc_json, reading_minutes, cover_media_id, seo_description, og_image_key, featured, created_at, updated_at) VALUES (${sqlStr(p.id)}, 'en', NULL, ${sqlStr(p.slug)}, ${sqlStr(p.title)}, ${sqlStr(p.excerpt)}, 'published', ${p.publishedAt}, ${sqlStr(contentJson)}, ${sqlStr(rendered.html)}, ${sqlStr(tocJson)}, ${rendered.readingMinutes}, ${sqlStr(p.coverMediaId)}, NULL, NULL, ${p.featured}, ${p.publishedAt}, ${now});`,
		);
		sqlLines.push(
			`INSERT OR REPLACE INTO post_tags (post_id, tag_id) VALUES (${sqlStr(p.id)}, ${sqlStr(p.tagId)});`,
		);
		const mediaIds = new Set<string>([p.coverMediaId]);
		for (const block of p.doc.content) {
			if (block.type === "figure") mediaIds.add(block.attrs.mediaId);
		}
		for (const mid of mediaIds) {
			sqlLines.push(
				`INSERT OR REPLACE INTO post_media (post_id, media_id) VALUES (${sqlStr(p.id)}, ${sqlStr(mid)});`,
			);
		}
		sqlLines.push(`DELETE FROM posts_fts WHERE post_id = ${sqlStr(p.id)};`);
		sqlLines.push(
			`INSERT INTO posts_fts (title, excerpt, plain_text, locale, post_id) VALUES (${sqlStr(p.title)}, ${sqlStr(p.excerpt)}, ${sqlStr(rendered.plainText)}, 'en', ${sqlStr(p.id)});`,
		);
	}

	// Seed default site_settings only if not already set (INSERT OR IGNORE).
	const profileEntries: [string, string][] = [
		["authorName", DEFAULT_SITE_PROFILE.authorName],
		["authorHandle", DEFAULT_SITE_PROFILE.authorHandle],
		["shortBio", DEFAULT_SITE_PROFILE.shortBio],
		["bio", DEFAULT_SITE_PROFILE.bio],
		["portfolioUrl", DEFAULT_SITE_PROFILE.portfolioUrl],
		["githubUrl", DEFAULT_SITE_PROFILE.githubUrl],
		["contactEmail", DEFAULT_SITE_PROFILE.contactEmail],
		["colophon", DEFAULT_SITE_PROFILE.colophon],
		["portraitMediaId", "starter-media-window"],
	];
	for (const [k, v] of profileEntries) {
		sqlLines.push(
			`INSERT OR IGNORE INTO site_settings (key, value, updated_at) VALUES (${sqlStr(k)}, ${sqlStr(v)}, ${now});`,
		);
	}

	const sqlPath = join(tmpDir, "seed-starter.sql");
	writeFileSync(sqlPath, `${sqlLines.join("\n")}\n`, "utf8");
	runWrangler(["d1", "execute", DB_NAME, targetFlag, "--file", sqlPath]);
	console.log(
		"Starter content seeded successfully (5 posts, 4 tags, 6 photos).",
	);
} finally {
	rmSync(tmpDir, { recursive: true, force: true });
}
