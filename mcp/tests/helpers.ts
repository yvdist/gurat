import { env } from "cloudflare:workers";
import type { ImagesBinding, R2Bucket } from "@cloudflare/workers-types";
import type { ImageDeps } from "../src/images";
import type { McpEnv } from "../src/index";
import { createHandler } from "../src/index";

export const TOKEN = "test-bearer-token";

export function testEnv(): McpEnv {
	return {
		DB: env.DB,
		SITE_URL: "http://localhost",
		MCP_BEARER_TOKEN: TOKEN,
		MEDIA: fakeMediaBucket().bucket,
		IMAGES: {} as ImagesBinding,
	};
}

export function testEnvNoToken(): McpEnv {
	return {
		DB: env.DB,
		SITE_URL: "http://localhost",
		MCP_BEARER_TOKEN: undefined,
		MEDIA: fakeMediaBucket().bucket,
		IMAGES: {} as ImagesBinding,
	};
}

export function rpc(
	method: string,
	params: unknown,
	id: number | string = 1,
	token: string = TOKEN,
): Request {
	return new Request("http://localhost/mcp", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
	});
}

/**
 * Stateless (pre-handshake) requests are served over SSE even with
 * `responseMode: "json"` — decode the `data:` frame into the JSON-RPC body.
 */
export async function rpcJson(
	env: McpEnv,
	method: string,
	params: unknown,
	opts: { deps?: ImageDeps } = {},
): Promise<{ status: number; body: unknown }> {
	const res = await createHandler(env, opts.deps).fetch(rpc(method, params));
	const text = await res.text();
	const contentType = res.headers.get("content-type") ?? "";
	if (contentType.includes("text/event-stream")) {
		const dataLine = text
			.split("\n")
			.map((l) => l.trim())
			.find((l) => l.startsWith("data:"));
		if (!dataLine)
			throw new Error(`SSE response without data frame: ${text.slice(0, 200)}`);
		return {
			status: res.status,
			body: JSON.parse(dataLine.slice("data:".length).trim()),
		};
	}
	let body: unknown = text;
	try {
		body = JSON.parse(text);
	} catch {
		// Plain-text envelope; leave raw.
	}
	return { status: res.status, body };
}

export function toolResult(body: unknown): { text: string; isError: boolean } {
	const result = (
		body as { result: { content: { text: string }[]; isError?: boolean } }
	).result;
	const text = result.content.map((c) => c.text).join("\n");
	return { text, isError: result.isError ?? false };
}

// In-memory R2 stand-in (mirrors tests/media.api.test.ts): records put
// options and supports get/delete. Fresh store per call.
export function fakeMediaBucket() {
	const store = new Map<string, { bytes: Uint8Array; options: unknown }>();
	return {
		store,
		bucket: {
			put: async (key: string, value: Uint8Array, options?: unknown) => {
				store.set(key, { bytes: value.slice(), options });
				return null;
			},
			get: async (key: string) => {
				const hit = store.get(key);
				if (!hit) return null;
				return { key, ...hit };
			},
			delete: async (key: string | string[]) => {
				for (const k of Array.isArray(key) ? key : [key]) store.delete(k);
			},
		} as unknown as R2Bucket,
	};
}

/** MCP test env with a caller-owned MEDIA bucket (IMAGES unused — injected). */
export function testEnvMedia(bucket: R2Bucket): McpEnv {
	return {
		DB: env.DB,
		SITE_URL: "http://localhost",
		MCP_BEARER_TOKEN: TOKEN,
		MEDIA: bucket,
		IMAGES: {} as ImagesBinding,
	};
}

/** Minimal lossy WebP with 14-bit w/h header (mirrors media.api.test.ts). */
export function testWebp(w: number, h: number): Uint8Array {
	return new Uint8Array([
		0x52,
		0x49,
		0x46,
		0x46,
		0x1a,
		0,
		0,
		0,
		0x57,
		0x45,
		0x42,
		0x50,
		0x56,
		0x50,
		0x38,
		0x20,
		0x0e,
		0,
		0,
		0,
		0x10,
		0x20,
		0x00,
		0x9d,
		0x01,
		0x2a,
		w & 0xff,
		(w >> 8) & 0x3f,
		h & 0xff,
		(h >> 8) & 0x3f,
	]);
}
