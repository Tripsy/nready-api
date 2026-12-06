import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { Configuration } from '@/config/settings.config';
import CategoryEntity from '@/features/category/category.entity';
import {
	type CategoryService,
	categoryService,
} from '@/features/category/category.service';
import { CategoryValidator } from '@/features/category/category.validator';
import asyncHandler from '@/helpers/async.handler';
import { type CacheProvider, cacheProvider } from '@/providers/cache.provider';
import { BaseController } from '@/shared/abstracts/controller.abstract';

/**
 * The anonymous face of the category tree. No policy is consulted anywhere in here - the
 * route is open by design, and what keeps it safe is the *shape* of what it can ask for:
 * `publicFind` has no status or deleted filter, and `findByFilterPublic` pins both. Adding a
 * filter to either that could widen the set is what would break that.
 */
class CategoryPublicController extends BaseController {
	constructor(
		private validator: CategoryValidator,
		private cache: CacheProvider,
		private categoryService: CategoryService,
	) {
		super();
	}

	/**
	 * Cached whole for `cache.pageTtl`, keyed by a digest of the validated query - language
	 * included, filled in below before the key is taken - so one entry serves every caller.
	 *
	 * Hours rather than the products list's `cache.publicTtl`: the result is built from
	 * `category` and `category_content` rows alone, and every write to them goes through
	 * `CategoryService`, which drops the whole `category:public-list` keyspace after commit
	 * (`cleanPublicList`). Nothing about it moves with the clock.
	 */
	public find = asyncHandler(async (req: Request, res: Response) => {
		const data = this.validate(this.validator.publicFind, req.query, res);

		if (!data.filter.language) {
			data.filter.language = res.locals.language;
		}

		const cacheGetResults = await this.cache.getJson(
			this.cache.buildKey(
				CategoryEntity.NAME,
				'public-list',
				data.filter.language,
				createHash('sha256')
					.update(JSON.stringify(data))
					.digest('hex')
					.slice(0, 32),
			),
			async () => {
				const [entries, total] =
					await this.categoryService.findByFilterPublic(data);

				return {
					entries: entries,
					pagination: {
						page: data.page,
						limit: data.limit,
						total: total,
					},
					query: data,
				};
			},
			Configuration.get('cache.pageTtl'),
		);

		res.locals.output.meta(cacheGetResults.isCached, 'isCached');
		res.locals.output.json(cacheGetResults.json);

		res.type('json').send(res.locals.output.serialize());
	});
}

export const categoryPublicController = new CategoryPublicController(
	new CategoryValidator('category'),
	cacheProvider,
	categoryService,
);
