import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./client";
import { siteSettings } from "./schema";

export interface SiteProfile {
	authorName: string;
	authorHandle: string;
	shortBio: string;
	bio: string;
	portfolioUrl: string;
	githubUrl: string;
	contactEmail: string;
	colophon: string;
	portraitMediaId: string | null;
}

export const DEFAULT_SITE_PROFILE: SiteProfile = {
	authorName: "Yudistira Eka Pratama",
	authorHandle: "yvdist",
	shortBio:
		"Personal notebook of Yudistira Eka Pratama (yvdist) — a quiet corner on the web for essays, reflections, and notes written freely in whichever language fits the thought.",
	bio: "Gurat is the personal writing space of Yudistira Eka Pratama (yvdist). I built it because I wanted a calm, unhurried place of my own on the internet — no algorithms, no noise, and no obligation to write in a single language.\n\nJust notes on software, craft, books, and everyday life whenever something feels worth keeping.",
	portfolioUrl: "https://yvdist.com",
	githubUrl: "https://github.com/yvdist",
	contactEmail: "yudistiraeka.pratama012@gmail.com",
	colophon:
		"Set in Newsreader and IBM Plex Mono. Built with Astro on Cloudflare. Written in a custom editor.",
	portraitMediaId: null,
};

function isSafeHttpUrl(raw: string): boolean {
	if (raw === "") return true;
	try {
		const url = new URL(raw);
		return url.protocol === "http:" || url.protocol === "https:";
	} catch {
		return false;
	}
}

export const siteProfilePatchSchema = z
	.object({
		authorName: z.string().trim().min(1).max(120).optional(),
		authorHandle: z.string().trim().min(1).max(60).optional(),
		shortBio: z.string().trim().max(500).optional(),
		bio: z.string().trim().max(3000).optional(),
		portfolioUrl: z
			.string()
			.trim()
			.max(300)
			.refine(isSafeHttpUrl, "Must be a valid http(s) URL")
			.optional(),
		githubUrl: z
			.string()
			.trim()
			.max(300)
			.refine(isSafeHttpUrl, "Must be a valid http(s) URL")
			.optional(),
		contactEmail: z
			.string()
			.trim()
			.max(200)
			.refine(
				(v) => v === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
				"Must be a valid email address",
			)
			.optional(),
		colophon: z.string().trim().max(400).optional(),
		portraitMediaId: z.string().nullable().optional(),
	})
	.strict();

export type SiteProfilePatch = z.infer<typeof siteProfilePatchSchema>;

const SETTING_KEYS: (keyof SiteProfile)[] = [
	"authorName",
	"authorHandle",
	"shortBio",
	"bio",
	"portfolioUrl",
	"githubUrl",
	"contactEmail",
	"colophon",
	"portraitMediaId",
];

/** Read site profile from `site_settings`, falling back to personal defaults. */
export async function getSiteProfile(db: Db): Promise<SiteProfile> {
	const profile: SiteProfile = { ...DEFAULT_SITE_PROFILE };
	try {
		const rows = await db.select().from(siteSettings);
		for (const row of rows) {
			if (!SETTING_KEYS.includes(row.key as keyof SiteProfile)) continue;
			if (row.key === "portraitMediaId") {
				profile.portraitMediaId = row.value === "" ? null : row.value;
			} else {
				profile[row.key as Exclude<keyof SiteProfile, "portraitMediaId">] =
					row.value;
			}
		}
	} catch {
		// Graceful fallback if table is unmigrated or empty.
	}
	return profile;
}

/** Upsert one or more profile keys into `site_settings` and return updated profile. */
export async function updateSiteProfile(
	db: Db,
	patch: SiteProfilePatch,
): Promise<SiteProfile> {
	const now = Date.now();
	const entries: { key: string; value: string }[] = [];
	for (const key of SETTING_KEYS) {
		const val = patch[key];
		if (val === undefined) continue;
		entries.push({
			key,
			value: val === null ? "" : val,
		});
	}
	const ops = entries.map((entry) =>
		db
			.insert(siteSettings)
			.values({
				key: entry.key,
				value: entry.value,
				updatedAt: now,
			})
			.onConflictDoUpdate({
				target: siteSettings.key,
				set: {
					value: sql`excluded.value`,
					updatedAt: sql`excluded.updated_at`,
				},
			}),
	);
	const [first, ...rest] = ops;
	if (first) await db.batch([first, ...rest]);
	return getSiteProfile(db);
}
