import type { APIRoute } from "astro";
import { SITE } from "../config/site";
import { getEnv } from "../lib/env";
import { createDb, listPublishedPosts, listTags } from "../server/db";
import { isFresh, quotedEtag, sha256Hex } from "../server/discovery/http";
import {
	buildSitemapEntries,
	renderSitemapXml,
	type SitemapPost,
	type SitemapTag,
	sitemapLastModified,
} from "../server/discovery/sitemap";

export const prerender = false;

const STATICS = ["/", "/writing", "/tags", "/about"];
const PAGE_LIMIT = 50;

type Db = ReturnType<typeof createDb>;

async function allPosts(db: Db, now: number): Promise<SitemapPost[]> {
	const out: SitemapPost[] = [];
	let cursor: string | undefined;
	for (;;) {
		const page = await listPublishedPosts(
			db,
			{
				limit: PAGE_LIMIT,
				...(cursor === undefined ? {} : { cursor }),
			},
			now,
		);
		for (const p of page.items) {
			out.push({
				slug: p.slug,
				updatedAt: p.updatedAt,
				locale: "en",
				groupId: null,
			});
		}
		if (page.nextCursor === null) break;
		cursor = page.nextCursor;
	}
	return out;
}

async function liveTags(db: Db, now: number): Promise<SitemapTag[]> {
	const out: SitemapTag[] = [];
	for (const tag of await listTags(db, undefined, now)) {
		if (tag.postCount === 0) continue;
		const { items } = await listPublishedPosts(
			db,
			{ tagSlug: tag.slug, limit: 1 },
			now,
		);
		out.push({
			slug: tag.slug,
			lastModified: items[0]?.updatedAt ?? null,
		});
	}
	return out;
}

export const GET: APIRoute = async ({ request }) => {
	const env = getEnv();
	const db = createDb(env.DB);
	const now = Date.now();

	const posts = await allPosts(db, now);
	const entries = buildSitemapEntries({
		locale: "en",
		staticPaths: STATICS,
		tags: await liveTags(db, now),
		posts,
		postHrefs: new Map(),
	});

	const xml = renderSitemapXml(SITE.url, entries);
	const lastModified = sitemapLastModified(entries);
	const etag = quotedEtag(await sha256Hex(xml));
	if (isFresh(request, etag, lastModified)) {
		return new Response(null, { status: 304 });
	}
	const headers: Record<string, string> = {
		"Content-Type": "application/xml; charset=utf-8",
		ETag: etag,
	};
	if (lastModified !== null) {
		headers["Last-Modified"] = new Date(lastModified).toUTCString();
	}
	return new Response(xml, { status: 200, headers });
};
