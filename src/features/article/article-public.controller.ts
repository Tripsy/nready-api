import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { Configuration } from '@/config/settings.config';
import ArticleEntity, {
	ArticleVisibilityEnum,
} from '@/features/article/article.entity';
import {
	type ArticleService,
	articleService,
} from '@/features/article/article.service';
import { ArticleValidator } from '@/features/article/article.validator';
import {
	type ArticleAccessPolicy,
	articleAccessPolicy,
} from '@/features/article/article-access.policy';
import ArticleVisibilityRuleRepository, {
	type ArticleVisibilityRuleFields,
} from '@/features/article/article-visibility-rule.repository';
import asyncHandler from '@/helpers/async.handler';
import { getRequestCountry } from '@/helpers/request.helper';
import { applyPublicCacheControl } from '@/middleware/public-cache.middleware';
import { type CacheProvider, cacheProvider } from '@/providers/cache.provider';
import { BaseController } from '@/shared/abstracts/controller.abstract';
import type { EntityId } from '@/shared/types/entity-id.type';

class ArticlePublicController extends BaseController {
	constructor(
		private validator: ArticleValidator,
		private cache: CacheProvider,
		private articleService: ArticleService,
		private articleAccess: ArticleAccessPolicy,
	) {
		super();
	}

	/**
	 * `res.locals.auth` is still read even though the route is open: `requires_auth` and
	 * `requires_subscription` are evaluated against whoever the caller turns out to be, so an
	 * anonymous route and an authenticated reader are not mutually exclusive here.
	 */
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

		const ref = await this.articleService.resolvePublicRef(
			data.slug,
			language,
		);

		/*
		 * The rule lives under its own key rather than inside the payload, so the response
		 * object can never carry the article's access configuration to the reader being
		 * gated by it. Only restricted articles pay
		 * the extra lookup; the cached half holds no password hash (see the repository).
		 */
		const rule =
			ref.visibility === ArticleVisibilityEnum.RESTRICTED
				? await this.loadVisibilityRule(ref.id)
				: null;

		await this.articleAccess.assertAccess(
			ref,
			res.locals.auth,
			{
				country: getRequestCountry(req),
				password: data.password,
			},
			rule,
		);

		/*
		 * Shareable only when the gate above let everyone through. A restricted article answers
		 * by who is asking - session, subscription, country, password - so a shared cache must
		 * never hold it; route-level `publicCacheControl` cannot tell the two apart before the
		 * article is resolved. `errorHandler` overrides the header on any throw after this.
		 */
		if (ref.visibility === ArticleVisibilityEnum.PUBLIC) {
			applyPublicCacheControl(req, res);
		}

		const cacheGetResults = await this.cache.getJson(
			this.cache.buildKey(
				ArticleEntity.NAME,
				ref.id.toString(),
				language,
				'public-read',
			),
			() => this.articleService.getPublicEntryById(ref.id, language),
			/*
			 * Hours, not `cache.ttl`: every write the page shows cleans it - the article's own
			 * (crons included, they write through the service) and, through the hooks in
			 * `article.bootstrap.ts`, its category wording, cover and author. Nothing in it
			 * moves with the clock: the publish window and the visibility are read fresh by
			 * `resolvePublicRef` above, so no entry needs a cap.
			 */
			Configuration.get('cache.pageTtl'),
		);

		// Spliced in as stored - see `CacheProvider.getJson`
		res.locals.output.meta(cacheGetResults.isCached, 'isCached');
		res.locals.output.json(cacheGetResults.json);

		res.type('json').send(res.locals.output.serialize());
	});

	/**
	 * Sibling cache key to the payload, so `article:<id>*` invalidation drops both together -
	 * a rule edit goes through `ArticleService`, which cleans that prefix after commit.
	 *
	 * The cast is the cache boundary: `get` returns whatever was deserialized from Redis, and
	 * the loader is the only thing that decides the shape.
	 */
	private async loadVisibilityRule(
		id: EntityId,
	): Promise<ArticleVisibilityRuleFields | null> {
		const results = await this.cache.get(
			this.cache.buildKey(
				ArticleEntity.NAME,
				id.toString(),
				'visibility-rule',
			),
			() => ArticleVisibilityRuleRepository.findFields(id),
		);

		return results.data as ArticleVisibilityRuleFields | null;
	}

	/**
	 * Cached whole for `cache.publicTtl`, with no invalidation - the products list's trade
	 * (`rules/database.md` §6). A page is built from articles, their authors, categories and
	 * cover images, so no single write knows which pages it changed, and `filterPublished`
	 * moves with the clock: an article reaching its `publish_at` joins the listing with no
	 * write at all. The TTL is the lateness accepted for both. The article page reads its own
	 * id-keyed entry, invalidated on every write, so it is never behind the listing.
	 *
	 * Keyed by a digest of the validated query, which holds everything the result varies by -
	 * language included, filled in below before the key is taken. Unlike `read`, nothing here
	 * depends on the caller: a restricted article is listed by its rule's `is_listed` alone, and
	 * the access gate runs when it is opened, so one entry serves every caller.
	 */
	public find = asyncHandler(async (req: Request, res: Response) => {
		const data = this.validate(this.validator.publicFind, req.query, res);

		if (!data.filter.language) {
			data.filter.language = res.locals.language;
		}

		const cacheGetResults = await this.cache.getJson(
			this.cache.buildKey(
				ArticleEntity.NAME,
				'public-list',
				data.filter.language,
				createHash('sha256')
					.update(JSON.stringify(data))
					.digest('hex')
					.slice(0, 32),
			),
			async () => {
				const [entries, hasMore] =
					await this.articleService.findByFilterPublic(data);

				// `has_more` in place of a `total` - see `findByFilterPublic`. The storefront's
				// infinite feed is the only reader, and all it asks is whether to fetch the
				// next page.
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

export const articlePublicController = new ArticlePublicController(
	new ArticleValidator('article'),
	cacheProvider,
	articleService,
	articleAccessPolicy,
);
