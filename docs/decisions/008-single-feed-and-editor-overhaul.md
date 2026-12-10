# ADR 008 — Unified Language-Free Feed, Anti-Drift CSP & Editor Overhaul

**Date:** 2026-12-10
**Status:** Accepted

## Context

1. **Bilingual split friction:** `spec/00-overview.md` originally mandated separate `en` and `id` feeds (`/writing/*` vs `/id/writing/*`). In real personal use, writing an essay in Indonesian meant it disappeared when viewing the English feed, forcing artificial duplication or empty homepages.
2. **CSP inline hash drift:** Hardcoding `PUBLIC_SCRIPT_HASHES` in `src/server/security/csp.ts` caused a silent 1-character typo to block all interactive public buttons (`MENU +`, `LIGHT / DARK`, `copy link`).
3. **Editor friction:** The initial `Editor.svelte` lacked a visible body placeholder, persistent formatting toolbar, visual media thumbnails, inline tag creation, `Ctrl+S` save, honest error reporting, and Markdown paste/export.

## Decisions

1. **Language-free unified stream:** All public queries (`posts.ts`, `tags.ts`, `fts.ts`), RSS (`/feed.xml`), and sitemap (`/sitemap.xml`) serve all published posts in one unified chronological stream regardless of the language of each essay. Legacy `/id/*` routes return `301` permanent redirects to their canonical unprefixed paths.
2. **Additive-only D1 migration (`0003_gurat_overhaul.sql`):** Existing columns (`posts.locale`, `posts.translation_group_id`, `tags.label_id`) are retained as dormant defaults rather than dropped. Added `posts.featured` for hero pinning and `site_settings` for owner-editable `/about` & author profile metadata.
3. **Anti-drift CSP:** Public interaction scripts live in static `public/site.js` (`script-src 'self'`), while `src/middleware.ts` dynamically hashes only the tiny pre-paint `<script is:inline>` theme block per HTML response.
4. **Notion/Substack-hybrid editor:** Added sticky formatting bar, 14-item `/` slash menu, empty-line `+` trigger, visual thumbnail media picker, inline figure controls, inline tag creation, `localStorage` draft recovery, Markdown paste & `.md` export, and full-fidelity preview.

## Consequences

- Zero duplicate-post burden for the author; Indonesian and English essays coexist naturally on `/`, `/writing`, `/tags`, and `/search`.
- `public/site.js` eliminates future CSP hash-drift regressions on public UI changes while keeping public JS tiny.
- Existing tests and MCP tools were updated to treat `locale` as optional/dormant.
