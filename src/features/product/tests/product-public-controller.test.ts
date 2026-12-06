import { jest } from '@jest/globals';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '@/app';
import { Configuration } from '@/config/settings.config';
import { NotFoundError } from '@/exceptions';
import { getProductEntityMock } from '@/features/product/product.mock';
import productRoutes from '@/features/product/product.routes';
import { productService } from '@/features/product/product.service';
import productPublicRoutes from '@/features/product/product-public.routes';
import { productStockService } from '@/features/product/product-stock.service';
import { cacheProvider } from '@/providers/cache.provider';
import { withDebugResponse } from '@/tests/jest-controller.setup';
import { mockId } from '@/tests/mocks/uuid.mock';

let app: Express;

beforeAll(async () => {
	app = await createApp();
});

beforeEach(() => {
	jest.restoreAllMocks();
});

const controller = 'ProductPublicController';
const basePath = (await productPublicRoutes()).basePath;
const adminBasePath = (await productRoutes()).basePath;

/*
 * These routes have no policy call, so the standard 401/403 builders do not apply. What has to be
 * proven instead is that an *unauthenticated* caller is served, and that what a visitor may see is
 * decided by the query rather than by a gate the controller could forget to call.
 */
describe(controller, () => {
	const entity = getProductEntityMock();

	// Both public surfaces answer with the cover image attached (`attachCoverImages`), and the
	// listing also attaches every variant (`attachVariants`), so the mocked service has to return
	// that shape rather than the bare entity
	const publicEntry = { ...entity, cover_image: null, variants: [] };

	it('find should answer an unauthenticated caller', async () => {
		jest.spyOn(productService, 'findByFilterPublic').mockResolvedValue([
			[publicEntry],
			false,
		]);

		const response = await request(app).get(basePath);

		withDebugResponse(() => {
			expect(response.status).toBe(200);
			expect(response.body).toHaveProperty('success', true);
			expect(response.body.data.entries).toHaveLength(1);
			expect(response.body.data.pagination).toEqual({
				page: 1,
				limit: expect.any(Number),
				has_more: false,
			});
		}, response);
	});

	it('read should answer an unauthenticated caller', async () => {
		jest.spyOn(productService, 'resolvePublicRef').mockResolvedValue(
			entity,
		);
		jest.spyOn(productService, 'getPublicEntryById').mockResolvedValue(
			publicEntry,
		);

		const response = await request(app).get(`${basePath}/pizza-margherita`);

		withDebugResponse(() => {
			expect(response.status).toBe(200);
			expect(response.body.data).toHaveProperty('id', entity.id);
		}, response);
	});

	/*
	 * The slug resolves to an id first, so the cached payload is keyed the way
	 * `cleanEntityCache` invalidates - by `product:<id>*`, and an edit shows at once.
	 */
	it('read should resolve the slug before loading the payload', async () => {
		const resolvePublicRef = jest
			.spyOn(productService, 'resolvePublicRef')
			.mockResolvedValue(entity);

		const getPublicEntryById = jest
			.spyOn(productService, 'getPublicEntryById')
			.mockResolvedValue(publicEntry);

		await request(app).get(`${basePath}/pizza-margherita?language=en`);

		expect(resolvePublicRef).toHaveBeenCalledWith('pizza-margherita', 'en');
		expect(getPublicEntryById).toHaveBeenCalledWith(entity.id, 'en');
	});

	it('read lower-cases and trims the slug before resolving it', async () => {
		const resolvePublicRef = jest
			.spyOn(productService, 'resolvePublicRef')
			.mockResolvedValue(entity);

		jest.spyOn(productService, 'getPublicEntryById').mockResolvedValue(
			publicEntry,
		);

		await request(app).get(`${basePath}/Pizza-Margherita`);

		expect(resolvePublicRef).toHaveBeenCalledWith(
			'pizza-margherita',
			expect.any(String),
		);
	});

	/*
	 * A product outside the sellable window is not addressable here at all - the repository
	 * filter is what decides that, and it answers 404 rather than leaking the product's
	 * existence through a different status code.
	 */
	it('read should answer 404 for a product outside the sellable window', async () => {
		jest.spyOn(productService, 'resolvePublicRef').mockRejectedValue(
			new NotFoundError('product.error.not_found'),
		);

		const response = await request(app).get(`${basePath}/pizza-margherita`);

		withDebugResponse(() => {
			expect(response.status).toBe(404);
		}, response);
	});

	it('find only ever reaches the public listing method', async () => {
		const findByFilterPublic = jest
			.spyOn(productService, 'findByFilterPublic')
			.mockResolvedValue([[], false]);

		const findByFilter = jest.spyOn(productService, 'findByFilter');

		await request(app).get(basePath);

		expect(findByFilterPublic).toHaveBeenCalled();
		expect(findByFilter).not.toHaveBeenCalled();
	});

	/*
	 * Neither the slug lookup nor the listing is invalidated by any write, so both must be held
	 * for the short `cache.publicTtl` - never the default TTL - while the id-keyed payload keeps
	 * the default, since `cleanEntityCache` drops it on every edit.
	 */
	it('read caches the slug lookup for the public TTL, the page for the page TTL', async () => {
		const cacheGet = jest.spyOn(cacheProvider, 'get');
		const cacheGetJson = jest.spyOn(cacheProvider, 'getJson');

		jest.spyOn(productService, 'resolvePublicRef').mockResolvedValue(
			entity,
		);
		jest.spyOn(productService, 'getPublicEntryById').mockResolvedValue(
			publicEntry,
		);

		await request(app).get(`${basePath}/pizza-margherita?language=en`);

		expect(cacheGet).toHaveBeenCalledWith(
			cacheProvider.buildKey(
				'product',
				'public-ref',
				'en',
				'pizza-margherita',
			),
			expect.any(Function),
			Configuration.get('cache.publicTtl'),
		);
		// Every write the page shows cleans it, so it is kept for `pageTtl`, capped by the
		// next VAT change - which no write announces
		expect(cacheGetJson).toHaveBeenCalledWith(
			cacheProvider.buildKey('product', entity.id, 'en', 'public-read'),
			expect.any(Function),
			Configuration.get('cache.pageTtl'),
			expect.any(Function),
		);
	});

	it('find caches the listing per query, for the public TTL', async () => {
		const cacheGet = jest.spyOn(cacheProvider, 'getJson');

		jest.spyOn(productService, 'findByFilterPublic').mockResolvedValue([
			[],
			false,
		]);

		await request(app).get(`${basePath}?page=1&filter[language]=en`);
		await request(app).get(`${basePath}?page=2&filter[language]=en`);

		const [firstKey, , firstTtl] = cacheGet.mock.calls[0];
		const [secondKey] = cacheGet.mock.calls[1];

		expect(firstKey).toContain(
			cacheProvider.buildKey('product', 'public-list', 'en'),
		);
		expect(firstKey).not.toBe(secondKey);
		expect(firstTtl).toBe(Configuration.get('cache.publicTtl'));
	});

	/*
	 * Both reads are the same for every caller, so a CDN or reverse proxy may hold them - see
	 * `publicCacheControl`. The headers are the whole contract with that cache.
	 */
	describe('shared caching', () => {
		const ttl = Configuration.get('cache.httpTtl');

		const expectShareable = (response: request.Response): void => {
			expect(response.headers['cache-control']).toBe(
				`public, max-age=0, s-maxage=${ttl}, stale-while-revalidate=${ttl * 2}`,
			);
			expect(response.headers.vary).toContain('Accept-Language');
			expect(response.headers.vary).toContain('X-Api-Key');
		};

		it('find and read are shareable', async () => {
			jest.spyOn(productService, 'findByFilterPublic').mockResolvedValue([
				[publicEntry],
				false,
			]);
			jest.spyOn(productService, 'resolvePublicRef').mockResolvedValue(
				entity,
			);
			jest.spyOn(productService, 'getPublicEntryById').mockResolvedValue(
				publicEntry,
			);

			const listing = await request(app).get(basePath);
			const page = await request(app).get(`${basePath}/pizza-margherita`);

			withDebugResponse(() => expectShareable(listing), listing);
			withDebugResponse(() => expectShareable(page), page);
		});

		it('answers 304 to a revalidation with the current ETag', async () => {
			jest.spyOn(productService, 'findByFilterPublic').mockResolvedValue([
				[publicEntry],
				false,
			]);

			const first = await request(app).get(basePath);
			const second = await request(app)
				.get(basePath)
				.set('If-None-Match', first.headers.etag);

			withDebugResponse(() => {
				expect(first.headers.etag).toBeDefined();
				expect(second.status).toBe(304);
			}, second);
		});

		it('an error behind a shareable route is never stored', async () => {
			jest.spyOn(productService, 'resolvePublicRef').mockRejectedValue(
				new NotFoundError('product.error.not_found'),
			);

			const response = await request(app).get(
				`${basePath}/pizza-margherita`,
			);

			withDebugResponse(() => {
				expect(response.status).toBe(404);
				expect(response.headers['cache-control']).toBe('no-store');
			}, response);
		});

		it('the stock level is not shareable', async () => {
			jest.spyOn(productStockService, 'getPublicStock').mockResolvedValue(
				[],
			);

			const response = await request(app).get(
				`${basePath}/${mockId(1)}/stock`,
			);

			withDebugResponse(() => {
				expect(response.status).toBe(200);
				expect(response.headers['cache-control']).toBeUndefined();
			}, response);
		});
	});

	it('does not share a prefix with the authorized routes', () => {
		// The whole reason these live under their own basePath: a slug must never be
		// dispatched to `/products/:id`, and no route-ordering rule should be load-bearing
		expect(basePath.startsWith(`${adminBasePath}/`)).toBe(false);
	});

	it('the authorized listing still rejects an unauthenticated caller', async () => {
		const response = await request(app).get(adminBasePath);

		withDebugResponse(() => {
			expect(response.status).toBe(401);
		}, response);
	});
});
