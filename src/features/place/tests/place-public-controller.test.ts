import { expect, jest } from '@jest/globals';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '@/app';
import { Configuration } from '@/config/settings.config';
import { getPlaceEntityMock } from '@/features/place/place.mock';
import { placeService } from '@/features/place/place.service';
import placePublicRoutes from '@/features/place/place-public.routes';
import { withDebugResponse } from '@/tests/jest-controller.setup';

let app: Express;

beforeAll(async () => {
	app = await createApp();
});

beforeEach(() => {
	jest.restoreAllMocks();
});

const controller = 'PlacePublicController';
const basePath = (await placePublicRoutes()).basePath;

/*
 * The route has no policy call, so the standard 401/403 builders do not apply. What it has to
 * show is that an unauthenticated caller is served, and that the answer - reference data, the
 * same for everyone - may be held by a shared cache (`publicCacheControl`).
 */
describe(controller, () => {
	const term = 'a'.repeat(Configuration.get('filter.termMinLength'));

	it('find should answer an unauthenticated caller, shareable', async () => {
		jest.spyOn(placeService, 'findCities').mockResolvedValue([
			getPlaceEntityMock(),
		]);

		const ttl = Configuration.get('cache.httpTtl');
		const response = await request(app).get(basePath).query({ term });

		withDebugResponse(() => {
			expect(response.status).toBe(200);
			expect(response.body.data.entries).toHaveLength(1);
			expect(response.headers['cache-control']).toBe(
				`public, max-age=0, s-maxage=${ttl}, stale-while-revalidate=${ttl * 2}`,
			);
			expect(response.headers.vary).toContain('Accept-Language');
		}, response);
	});
});
