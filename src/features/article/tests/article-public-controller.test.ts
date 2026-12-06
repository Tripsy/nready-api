import { jest } from '@jest/globals';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '@/app';
import { Configuration } from '@/config/settings.config';
import { UnauthorizedError } from '@/exceptions';
import {
	type ArticleVisibility,
	ArticleVisibilityEnum,
	resolveArticleSettings,
} from '@/features/article/article.entity';
import { getArticleEntityMock } from '@/features/article/article.mock';
import articleRoutes from '@/features/article/article.routes';
import { articleService } from '@/features/article/article.service';
import { articleAccessPolicy } from '@/features/article/article-access.policy';
import articlePublicRoutes from '@/features/article/article-public.routes';
import ArticleVisibilityRuleRepository from '@/features/article/article-visibility-rule.repository';
import { cacheProvider } from '@/providers/cache.provider';
import { withDebugResponse } from '@/tests/jest-controller.setup';

let app: Express;

beforeAll(async () => {
	app = await createApp();
});

beforeEach(() => {
	jest.restoreAllMocks();
});

const controller = 'ArticlePublicController';
const basePath = (await articlePublicRoutes()).basePath;
const adminBasePath = (await articleRoutes()).basePath;

/*
 * These routes have no policy call, so the standard 401/403 builders do not apply. What has to
 * be proven instead is that an *unauthenticated* caller is served, and that the access gate is
 * the thing deciding whether a restricted article comes back.
 */
describe(controller, () => {
	const entity = getArticleEntityMock();

	/*
	 * The public surfaces answer with the cover image attached (`attachCoverImages`) and with
	 * `details` traded for the resolved switches (`withSettings`), so the mocked service has to
	 * return that shape rather than the bare entity.
	 */
	const { details: _details, ...entityRead } = entity;

	const publicEntry = {
		...entityRead,
		cover_image: null,
		settings: resolveArticleSettings(entity.details),
	};

	// The listing keeps the entity shape: it selects no `details` and carries no switches - a
	// card decides nothing about whether the article takes comments.
	const listedEntry = { ...entity, cover_image: null };

	/*
	 * Straight through to the fetch, so the listing tests reach the service spy rather than an
	 * entry an earlier test - or an earlier run - left under the same query.
	 */
	const bypassCache = () =>
		jest
			.spyOn(cacheProvider, 'getJson')
			.mockImplementation(async (_key, fetchFunction) => ({
				isCached: false,
				json: JSON.stringify(await fetchFunction()),
			}));

	it('find should answer an unauthenticated caller', async () => {
		bypassCache();
		jest.spyOn(articleService, 'findByFilterPublic').mockResolvedValue([
			[listedEntry],
			false,
		]);

		const response = await request(app).get(basePath);

		withDebugResponse(() => {
			expect(response.status).toBe(200);
			expect(response.body).toHaveProperty('success', true);
			expect(response.body.data.pagination).toEqual({
				page: 1,
				limit: expect.any(Number),
				has_more: false,
			});
		}, response);
	});

	/*
	 * No write cleans the listing - publishing moves with the clock - so it is held for the
	 * short public TTL, like the products list, and never the page TTL.
	 */
	it('find caches the listing per query, for the public TTL', async () => {
		const cacheGetJson = bypassCache();

		jest.spyOn(articleService, 'findByFilterPublic').mockResolvedValue([
			[],
			false,
		]);

		await request(app).get(`${basePath}?page=1&filter[language]=en`);
		await request(app).get(`${basePath}?page=2&filter[language]=en`);

		const [firstKey, , firstTtl] = cacheGetJson.mock.calls[0];
		const [secondKey] = cacheGetJson.mock.calls[1];

		expect(firstKey).toContain(
			cacheProvider.buildKey('article', 'public-list', 'en'),
		);
		expect(firstKey).not.toBe(secondKey);
		expect(firstTtl).toBe(Configuration.get('cache.publicTtl'));
	});

	/*
	 * Every write the page shows cleans it, and the publish window is read fresh in front of
	 * it, so it is held for the page TTL rather than the default one.
	 */
	it('read caches the page by id, for the page TTL', async () => {
		const cacheGetJson = bypassCache();

		jest.spyOn(articleService, 'resolvePublicRef').mockResolvedValue(
			entity,
		);
		jest.spyOn(articleService, 'getPublicEntryById').mockResolvedValue(
			publicEntry,
		);
		jest.spyOn(articleAccessPolicy, 'assertAccess').mockResolvedValue();

		await request(app).get(`${basePath}/first-article`);

		const [key, , ttl] = cacheGetJson.mock.calls[0];

		// No `lang` and no `Accept-Language`, so the key carries the configured default -
		// `.env` and CI (no `.env`, so the settings fallback) disagree on what that is.
		expect(key).toBe(
			cacheProvider.buildKey(
				'article',
				entity.id.toString(),
				Configuration.language(),
				'public-read',
			),
		);
		expect(ttl).toBe(Configuration.get('cache.pageTtl'));
	});

	it('read should answer an unauthenticated caller and consult the access gate', async () => {
		jest.spyOn(articleService, 'resolvePublicRef').mockResolvedValue(
			entity,
		);
		jest.spyOn(articleService, 'getPublicEntryById').mockResolvedValue(
			publicEntry,
		);
		jest.spyOn(articleAccessPolicy, 'assertAccess').mockResolvedValue();

		const response = await request(app).get(`${basePath}/first-article`);

		withDebugResponse(() => {
			expect(response.status).toBe(200);
			expect(articleAccessPolicy.assertAccess).toHaveBeenCalled();
		}, response);
	});

	it('read should surface the access gate rejection', async () => {
		jest.spyOn(articleService, 'resolvePublicRef').mockResolvedValue(
			entity,
		);
		jest.spyOn(articleService, 'getPublicEntryById').mockResolvedValue(
			publicEntry,
		);
		jest.spyOn(articleAccessPolicy, 'assertAccess').mockRejectedValue(
			new UnauthorizedError('nope'),
		);

		const response = await request(app).get(`${basePath}/first-article`);

		withDebugResponse(() => {
			expect(response.status).toBe(401);
		}, response);
	});

	it('read should not consult the visibility rule for a public article', async () => {
		jest.spyOn(articleService, 'resolvePublicRef').mockResolvedValue({
			id: entity.id,
			visibility: ArticleVisibilityEnum.PUBLIC,
		});
		jest.spyOn(articleService, 'getPublicEntryById').mockResolvedValue(
			publicEntry,
		);
		jest.spyOn(articleAccessPolicy, 'assertAccess').mockResolvedValue();

		const findFields = jest.spyOn(
			ArticleVisibilityRuleRepository,
			'findFields',
		);

		await request(app).get(`${basePath}/first-article`);

		expect(findFields).not.toHaveBeenCalled();
	});

	it('read should keep the visibility rule out of the response', async () => {
		// The rule lives under a sibling cache key precisely so it cannot ride along in the
		// payload - the reader being gated must not be handed the gate's configuration
		jest.spyOn(articleService, 'resolvePublicRef').mockResolvedValue({
			id: entity.id,
			visibility: ArticleVisibilityEnum.RESTRICTED,
		});
		jest.spyOn(articleService, 'getPublicEntryById').mockResolvedValue(
			publicEntry,
		);
		jest.spyOn(
			ArticleVisibilityRuleRepository,
			'findFields',
		).mockResolvedValue({
			requires_auth: false,
			requires_subscription: false,
			allowed_countries: ['RO'],
			is_listed: true,
			has_password: true,
		});
		jest.spyOn(articleAccessPolicy, 'assertAccess').mockResolvedValue();

		const response = await request(app).get(`${basePath}/first-article`);

		withDebugResponse(() => {
			expect(response.status).toBe(200);
			expect(JSON.stringify(response.body)).not.toContain(
				'allowed_countries',
			);
			expect(JSON.stringify(response.body)).not.toContain('has_password');
		}, response);
	});

	it('does not share a prefix with the authorized routes', () => {
		// The whole reason these live under their own basePath: a slug must never be
		// dispatched to `/articles/:id`, and no route-ordering rule should be load-bearing
		expect(basePath.startsWith(`${adminBasePath}/`)).toBe(false);
	});

	it('the authorized listing still rejects an unauthenticated caller', async () => {
		const response = await request(app).get(adminBasePath);

		withDebugResponse(() => {
			expect(response.status).toBe(401);
		}, response);
	});

	/*
	 * The listing is the same for every caller, and so is a public article - a shared cache may
	 * hold both (`publicCacheControl`). A restricted article answers by who is asking, so it
	 * must never carry the header, even when the gate lets this caller in.
	 */
	describe('shared caching', () => {
		const ttl = Configuration.get('cache.httpTtl');
		const shareable = `public, max-age=0, s-maxage=${ttl}, stale-while-revalidate=${ttl * 2}`;

		const readAs = async (visibility: ArticleVisibility) => {
			jest.spyOn(articleService, 'resolvePublicRef').mockResolvedValue({
				id: entity.id,
				visibility,
			});
			jest.spyOn(articleService, 'getPublicEntryById').mockResolvedValue(
				publicEntry,
			);
			jest.spyOn(
				ArticleVisibilityRuleRepository,
				'findFields',
			).mockResolvedValue(null);
			jest.spyOn(articleAccessPolicy, 'assertAccess').mockResolvedValue();

			return request(app).get(`${basePath}/first-article`);
		};

		it('find is shareable', async () => {
			bypassCache();
			jest.spyOn(articleService, 'findByFilterPublic').mockResolvedValue([
				[listedEntry],
				false,
			]);

			const response = await request(app).get(basePath);

			withDebugResponse(() => {
				expect(response.headers['cache-control']).toBe(shareable);
				expect(response.headers.vary).toContain('Accept-Language');
				expect(response.headers.vary).toContain('X-Api-Key');
			}, response);
		});

		it('read of a public article is shareable', async () => {
			const response = await readAs(ArticleVisibilityEnum.PUBLIC);

			withDebugResponse(() => {
				expect(response.status).toBe(200);
				expect(response.headers['cache-control']).toBe(shareable);
			}, response);
		});

		it('read of a restricted article is not', async () => {
			const response = await readAs(ArticleVisibilityEnum.RESTRICTED);

			withDebugResponse(() => {
				expect(response.status).toBe(200);
				expect(response.headers['cache-control']).not.toBe(shareable);
			}, response);
		});
	});
});
