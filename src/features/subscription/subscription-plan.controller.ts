import type { Request, Response } from 'express';
import { lang } from '@/config/message.setup';
import SubscriptionPlanEntity from '@/features/subscription/subscription-plan.entity';
import {
	type SubscriptionPlanPolicy,
	subscriptionPlanPolicy,
} from '@/features/subscription/subscription-plan.policy';
import {
	type SubscriptionPlanService,
	subscriptionPlanService,
} from '@/features/subscription/subscription-plan.service';
import { SubscriptionPlanValidator } from '@/features/subscription/subscription-plan.validator';
import asyncHandler from '@/helpers/async.handler';
import { type CacheProvider, cacheProvider } from '@/providers/cache.provider';
import { BaseController } from '@/shared/abstracts/controller.abstract';

/**
 * Subscription plans, back office - the recurring terms a variant is sold under. Gated on the
 * `subscription` permissions (`SubscriptionPlanPolicy`).
 *
 * The validator reads the `subscription` locale namespace: a plan has no feature folder of its own.
 */
class SubscriptionPlanController extends BaseController {
	constructor(
		private policy: SubscriptionPlanPolicy,
		private validator: SubscriptionPlanValidator,
		private cache: CacheProvider,
		private subscriptionPlanService: SubscriptionPlanService,
	) {
		super();
	}

	public create = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canCreate(res.locals.auth);

		const data = this.validate(this.validator.create, req.body, res);

		const entry = await this.subscriptionPlanService.create(data);

		res.locals.output.data(entry);
		res.locals.output.message(lang('subscription.success.plan_create'));

		res.status(201).json(res.locals.output);
	});

	public read = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canRead(res.locals.auth);

		const data = this.validate(this.validator.read, req.params, res);

		const withDeleted = this.policy.allowDeleted(res.locals.auth);

		const cacheKey = this.cache.buildKey(
			SubscriptionPlanEntity.NAME,
			data.id.toString(),
			withDeleted ? 'with-deleted' : 'non-deleted',
			'read',
		);

		const cacheGetResults = await this.cache.get(cacheKey, () =>
			this.subscriptionPlanService.findById(data.id, withDeleted),
		);

		res.locals.output.meta(cacheGetResults.isCached, 'isCached');
		res.locals.output.data(cacheGetResults.data);

		res.json(res.locals.output);
	});

	public update = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canUpdate(res.locals.auth);

		const data = this.validate(
			this.validator.update,
			{
				...req.body,
				id: req.params.id,
			},
			res,
		);

		const existingEntry = await this.subscriptionPlanService.findById(
			data.id,
			false,
		);

		const entry = await this.subscriptionPlanService.updateData(
			existingEntry,
			data,
		);

		res.locals.output.message(lang('subscription.success.plan_update'));
		res.locals.output.data(entry);

		res.json(res.locals.output);
	});

	public statusUpdate = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canUpdate(res.locals.auth);

		const data = this.validate(
			this.validator.statusUpdate,
			req.params,
			res,
		);

		const existingEntry = await this.subscriptionPlanService.findById(
			data.id,
			false,
		);

		await this.subscriptionPlanService.updateStatus(
			existingEntry,
			data.status,
		);

		res.locals.output.message(
			lang('subscription.success.plan_status_update'),
		);

		res.json(res.locals.output);
	});

	public delete = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canDelete(res.locals.auth);

		const data = this.validate(this.validator.delete, req.params, res);

		await this.subscriptionPlanService.delete(data.id);

		res.locals.output.message(lang('subscription.success.plan_delete'));

		res.json(res.locals.output);
	});

	public restore = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canRestore(res.locals.auth);

		const data = this.validate(this.validator.restore, req.params, res);

		await this.subscriptionPlanService.restore(data.id);

		res.locals.output.message(lang('subscription.success.plan_restore'));

		res.json(res.locals.output);
	});

	public find = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canFind(res.locals.auth);

		const data = this.validate(this.validator.find, req.query, res);

		const [entries, total] =
			await this.subscriptionPlanService.findByFilter(
				data,
				this.policy.allowDeleted(res.locals.auth),
			);

		res.locals.output.data({
			entries: entries,
			pagination: {
				page: data.page,
				limit: data.limit,
				total: total,
			},
			query: data,
		});

		res.json(res.locals.output);
	});
}

export const subscriptionPlanController = new SubscriptionPlanController(
	subscriptionPlanPolicy,
	new SubscriptionPlanValidator('subscription'),
	cacheProvider,
	subscriptionPlanService,
);
