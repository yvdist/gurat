import type { APIRoute } from "astro";
import {
	getSiteProfileService,
	updateSiteProfileService,
} from "../../../server/admin/service";
import { adminJson, guard, readJson, serviceResponse } from "./_guard";

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
	const g = await guard(request, { mutating: false });
	if (g instanceof Response) return g;
	return adminJson({ profile: await getSiteProfileService(g.db) }, 200);
};

export const PUT: APIRoute = async ({ request }) => {
	const g = await guard(request, { mutating: true });
	if (g instanceof Response) return g;
	return serviceResponse(
		await updateSiteProfileService(g.db, await readJson(request)),
		"profile",
		200,
	);
};
