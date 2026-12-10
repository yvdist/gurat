import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createDb } from "../../src/server/db/client";
import { media } from "../../src/server/db/schema";
import type { ImageDeps } from "../src/images";
import {
	fakeMediaBucket,
	rpcJson,
	testEnvMedia,
	testWebp,
	toolResult,
} from "./helpers";

// Canned 1600x1000 PNG: 8-byte signature + IHDR chunk with big-endian
// w/h. parseDimensions reads IHDR only, so no IDAT/IEND is needed.
function png1600x1000(): Uint8Array {
	const bytes = new Uint8Array([
		0x89,
		0x50,
		0x4e,
		0x47,
		0x0d,
		0x0a,
		0x1a,
		0x0a,
		0x00,
		0x00,
		0x00,
		0x0d, // IHDR length
		0x49,
		0x48,
		0x44,
		0x52, // "IHDR"
		0x00,
		0x00,
		0x06,
		0x40, // width 1600
		0x00,
		0x00,
		0x03,
		0xe8, // height 1000
		0x08,
		0x02,
		0x00,
		0x00,
		0x00, // bit depth / color / compression / filter / interlace
		0x00,
		0x00,
		0x00,
		0x00, // CRC (unverified by the parser)
	]);
	return bytes;
}

/** Wrap bytes in a Response without tripping DOM BodyInit generics. */
function bytesResponse(bytes: Uint8Array): Response {
	return new Response(bytes.slice().buffer);
}

function depsFor(
	fetchImpl: () => Response,
	opts: Partial<ImageDeps> = {},
): ImageDeps {
	return {
		fetchFn: async () => fetchImpl(),
		transformFn: async (_bytes: Uint8Array, width: number) =>
			testWebp(width, Math.round((width * 1000) / 1600)),
		...opts,
	};
}

describe("add-image", () => {
	it("persists variants + D1 row on the happy path", async () => {
		const fake = fakeMediaBucket();
		const deps = depsFor(() => bytesResponse(png1600x1000()));
		const { status, body } = await rpcJson(
			testEnvMedia(fake.bucket),
			"tools/call",
			{
				name: "add-image",
				arguments: {
					imageUrl: "https://picsum.photos/id/1015/1600/1000",
					alt: "River",
				},
			},
			{ deps },
		);
		expect(status).toBe(200);
		const { text, isError } = toolResult(body);
		expect(isError).toBe(false);
		const { id } = JSON.parse(text) as { id: string };
		expect(id).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
		);

		expect([...fake.store.keys()].sort()).toEqual([
			`media/${id}/1600.webp`,
			`media/${id}/960.webp`,
		]);
		const put = fake.store.get(`media/${id}/960.webp`);
		expect(put?.options).toEqual({
			httpMetadata: {
				contentType: "image/webp",
				cacheControl: "public, max-age=31536000, immutable",
			},
		});

		const rows = await createDb(env.DB).select().from(media);
		const row = rows.find((r) => r.id === id);
		expect(row).toMatchObject({
			r2KeyPrefix: `media/${id}/`,
			mime: "image/webp",
			width: 1600,
			height: 1000,
			altDefault: "River",
			dominantColor: null,
		});
		expect(JSON.parse(row?.variantsJson ?? "[]")).toMatchObject([
			{ w: 960, key: `media/${id}/960.webp`, mime: "image/webp" },
			{ w: 1600, key: `media/${id}/1600.webp`, mime: "image/webp" },
		]);
	});

	it("rejects non-allowlisted hosts with unallowed-host(400)", async () => {
		const fake = fakeMediaBucket();
		const deps = depsFor(() => bytesResponse(png1600x1000()));
		const { body } = await rpcJson(
			testEnvMedia(fake.bucket),
			"tools/call",
			{
				name: "add-image",
				arguments: { imageUrl: "https://evil.example/x.jpg", alt: "" },
			},
			{ deps },
		);
		const { text, isError } = toolResult(body);
		expect(isError).toBe(true);
		expect(text).toContain("unallowed-host(400)");
		expect(fake.store.size).toBe(0);
	});

	it("maps upstream 404 to fetch-failed(502)", async () => {
		const fake = fakeMediaBucket();
		const deps = depsFor(() => new Response("nope", { status: 404 }));
		const { body } = await rpcJson(
			testEnvMedia(fake.bucket),
			"tools/call",
			{
				name: "add-image",
				arguments: { imageUrl: "https://picsum.photos/missing", alt: "" },
			},
			{ deps },
		);
		const { text, isError } = toolResult(body);
		expect(isError).toBe(true);
		expect(text).toContain("fetch-failed(502)");
		expect(fake.store.size).toBe(0);
	});

	it("rejects non-image bytes with bad-mimetype(400)", async () => {
		const fake = fakeMediaBucket();
		const deps = depsFor(() =>
			bytesResponse(new TextEncoder().encode("this is not an image")),
		);
		const { body } = await rpcJson(
			testEnvMedia(fake.bucket),
			"tools/call",
			{
				name: "add-image",
				arguments: { imageUrl: "https://picsum.photos/id/1/1600/1000" },
			},
			{ deps },
		);
		const { text, isError } = toolResult(body);
		expect(isError).toBe(true);
		expect(text).toContain("bad-mimetype(400)");
		expect(fake.store.size).toBe(0);
	});

	it("cleans up R2 keys when the second transform throws", async () => {
		const fake = fakeMediaBucket();
		let calls = 0;
		const deps: ImageDeps = {
			fetchFn: async () => bytesResponse(png1600x1000()),
			transformFn: async (_bytes: Uint8Array, width: number) => {
				calls += 1;
				if (calls === 2) throw new Error("resize blew up");
				return testWebp(width, Math.round((width * 1000) / 1600));
			},
		};
		const { body } = await rpcJson(
			testEnvMedia(fake.bucket),
			"tools/call",
			{
				name: "add-image",
				arguments: { imageUrl: "https://picsum.photos/id/2/1600/1000" },
			},
			{ deps },
		);
		const { text, isError } = toolResult(body);
		expect(isError).toBe(true);
		expect(text).toContain("transform-failed(502)");
		expect(fake.store.size).toBe(0);
	});
});
