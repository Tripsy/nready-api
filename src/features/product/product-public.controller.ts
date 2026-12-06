import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { Configuration } from '@/config/settings.config';
import ProductEntity from '@/features/product/product.entity';
import {
	type ProductService,
	productService,
} from '@/features/product/product.service';
import { ProductValidator } from '@/features/product/product.validator';
import {
	type ProductStockService,
	productStockService,
} from '@/features/product/product-stock.service';
import { vatRateService } from '@/features/vat-rate/vat-rate.service';
import asyncHandler from '@/helpers/async.handler';
import { type CacheProvider, cacheProvider } from '@/providers/cache.provider';
import { BaseController } from '@/shared/abstracts/controller.abstract';
import type { EntityId } from '@/shared/types/entity-id.type';

/**
 * The storefront surface. No policy: a catalog is public by definition, and what a visitor may
 * see is decided by the query instead - every read here goes through `filterBySellable`, so a
 * draft, an unreleased or a withdrawn product is not addressable by any route on this module.
 */
class ProductPublicController extends BaseController {
	constructor(
		private validator: ProductValidator,
		private cache: CacheProvider,
		private productService: ProductService,
		private productStockService: ProductStockService,
	) {
		super();
	}

	public read = asyncHandler(async (req: Request, res: Response) => {
		const data = this.validate(
			this.validator.publicRead,
			{
				...req.query,
				slug: req.params.slug,
			},
			res,
		);

		const language = data.language ?? res.locals.language;

		/*
		 * The slug resolves to an id first, so the cached payload is keyed the way
		 * `cleanEntityCache` invalidates - by `product:<id>*` - and an edit shows at once.
		 *
		 * The lookup itself is cached for `cache.publicTtl` only, by slug, and nothing
		 * invalidates it: the sellable window is part of the answer, so a product withdrawn or
		 * past `available_until` stays readable for up to that long, and a renamed slug keeps
		 * resolving as long. A miss is not cached - an unknown slug answers 404 from the
		 * database every time, so a product released a moment ago is reachable at once.
		 */
		const refCached = await this.cache.get(
			this.cache.buildKey(
				ProductEntity.NAME,
				'public-ref',
				language,
				data.slug,
			),
			async () =>
				(
					await this.productService.resolvePublicRef(
						data.slug,
						language,
					)
				).id,
			Configuration.get('cache.publicTtl'),
		);
		const productId = refCached.data as EntityId;

		const cacheGetResults = await this.cache.getJson(
			this.cache.buildKey(
				ProductEntity.NAME,
				productId,
				language,
				'public-read',
			),
			() => this.productService.getPublicEntryById(productId, language),
			/*
			 * Hours, not `cache.ttl`: every write the page shows cleans it (`product:<id>*` and
			 * the hooks in `product.bootstrap.ts`). The one change no write announces - a VAT
			 * rate dated ahead, which moves the gross prices - caps each entry instead.
			 */
			Configuration.get('cache.pageTtl'),
			() => vatRateService.nextChangeAt(),
		);

		// Spliced in as stored - see `CacheProvider.getJson`
		res.locals.output.meta(cacheGetResults.isCached, 'isCached');
		res.locals.output.json(cacheGetResults.json);

		res.type('json').send(res.locals.output.serialize());
	});

	/**
	 * Read apart from `read` so the level is never cached with the product - see
	 * `ProductStockService.getPublicStock`.
	 */
	public stock = asyncHandler(async (req: Request, res: Response) => {
		const data = this.validate(
			this.validator.publicStock,
			{ id: req.params.id },
			res,
		);

		res.locals.output.data({
			entries: await this.productStockService.getPublicStock(data.id),
		});

		res.json(res.locals.output);
	});

	/**
	 * Cached whole for `cache.publicTtl`, with no invalidation: a page of the listing is made
	 * of every product on it, their variants, prices, categories and cover images, so no single
	 * write knows which pages it changed. The TTL is the staleness accepted instead - a product
	 * leaving its sellable window, or an edit, reaches the listing that much late. The product
	 * page reads its own entry, invalidated by id, so it is never behind the listing.
	 *
	 * Keyed by a digest of the validated query, which holds everything the result varies by -
	 * language included, filled in below before the key is taken. Nothing per visitor goes into
	 * the result, so one entry serves every caller.
	 */
	public find = asyncHandler(async (req: Request, res: Response) => {
		const data = this.validate(this.validator.publicFind, req.query, res);

		if (!data.filter.language) {
			data.filter.language = res.locals.language;
		}

		const cacheGetResults = await this.cache.getJson(
			this.cache.buildKey(
				ProductEntity.NAME,
				'public-list',
				data.filter.language,
				createHash('sha256')
					.update(JSON.stringify(data))
					.digest('hex')
					.slice(0, 32),
			),
			async () => {
				const [entries, hasMore] =
					await this.productService.findByFilterPublic(data);

				/*
				 * `has_more` in place of the `total` other listings carry - see
				 * `findByFilterPublic`. The storefront's infinite feed is the only reader, and
				 * all it asks is whether to fetch the next page.
				 */
				return {
					entries: entries,
					pagination: {
						page: data.page,
						limit: data.limit,
						has_more: hasMore,
					},
					query: data,
				};
			},
			Configuration.get('cache.publicTtl'),
		);

		res.locals.output.meta(cacheGetResults.isCached, 'isCached');
		res.locals.output.json(cacheGetResults.json);

		res.type('json').send(res.locals.output.serialize());
	});
}

export const productPublicController = new ProductPublicController(
	new ProductValidator('product'),
	cacheProvider,
	productService,
	productStockService,
);
