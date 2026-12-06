import { expect, jest } from '@jest/globals';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '@/app';
import { Configuration } from '@/config/settings.config';
import { TemplateTypeEnum } from '@/features/template/template.entity';
import { getTemplateEntityMock } from '@/features/template/template.mock';
import { templateService } from '@/features/template/template.service';
import templatePublicRoutes from '@/features/template/template-public.routes';
import { cacheProvider } from '@/providers/cache.provider';
import { withDebugResponse } from '@/tests/jest-controller.setup';

let app: Express;

beforeAll(async () => {
	app = await createApp();
});

beforeEach(() => {
	jest.restoreAllMocks();

	// Straight through to the fetch, so the service spy answers rather than an entry an
	// earlier run left under the same label
	jest.spyOn(cacheProvider, 'get').mockImplementation(
		async (_key, fetchFunction) => ({
			isCached: false,
			data: await fetchFunction(),
		}),
	);
});

const controller = 'TemplatePublicController';
const basePath = (await templatePublicRoutes()).basePath;

/*
 * The route has no policy call, so the standard 401/403 builders do not apply. A page body is the
 * same for every caller, so a shared cache may hold it (`publicCacheControl`).
 */
describe(controller, () => {
	const page = {
		...getTemplateEntityMock(),
		label: 'terms',
		type: TemplateTypeEnum.PAGE,
	};

	it('read should answer an unauthenticated caller, shareable', async () => {
		const findByLabel = jest
			.spyOn(templateService, 'findByLabel')
			.mockResolvedValue(page);

		const ttl = Configuration.get('cache.httpTtl');
		const response = await request(app).get(`${basePath}/terms`);

		withDebugResponse(() => {
			expect(response.status).toBe(200);
			expect(findByLabel).toHaveBeenCalledWith(
				'terms',
				expect.any(String),
				TemplateTypeEnum.PAGE,
			);
			expect(response.headers['cache-control']).toBe(
				`public, max-age=0, s-maxage=${ttl}, stale-while-revalidate=${ttl * 2}`,
			);
			expect(response.headers.vary).toContain('Accept-Language');
		}, response);
	});
});
