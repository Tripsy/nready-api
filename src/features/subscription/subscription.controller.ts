import type { Request, Response } from 'express';
import { lang } from '@/config/message.setup';
import SubscriptionEntity from '@/features/subscription/subscription.entity';
import {
	type SubscriptionPolicy,
	subscriptionPolicy,
} from '@/features/subscription/subscription.policy';
import {
	type SubscriptionService,
	subscriptionService,
} from '@/features/subscription/subscription.service';
import { SubscriptionValidator } from '@/features/subscription/subscription.validator';
import asyncHandler from '@/helpers/async.handler';
import { type CacheProvider, cacheProvider } from '@/providers/cache.provider';
import { BaseController } from '@/shared/abstracts/controller.abstract';

/**
 * Subscriptions, back office. Every action is gated through `SubscriptionPolicy` on the
 * `subscription` permissions.
 *
 * Subscriptions normally start on their own, when an order holding a planned variant is
 * confirmed; `create` is the operator's way in for a line that was missed. Renewals are the
 * renewal cron's - nothing here raises a renewal document. `cancel` and `statusUpdate` change
 * what the cron does next, so both are `update` actions.
 */
class SubscriptionController extends BaseController {
	constructor(
		private policy: SubscriptionPolicy,
		private validator: SubscriptionValidator,
		private cache: CacheProvider,
		private subscriptionService: SubscriptionService,
	) {
		super();
	}

	public create = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canCreate(res.locals.auth);

		const data = this.validate(this.validator.create, req.body, res);

		const entry = await this.subscriptionService.create(data);

		res.locals.output.data(entry);
		res.locals.output.message(lang('subscription.success.create'));

		res.status(201).json(res.locals.output);
	});

	public read = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canRead(res.locals.auth);

		const data = this.validate(this.validator.read, req.params, res);

		const withDeleted = this.policy.allowDeleted(res.locals.auth);

		const cacheKey = this.cache.buildKey(
			SubscriptionEntity.NAME,
			data.id.toString(),
			withDeleted ? 'with-deleted' : 'non-deleted',
			'read',
		);

		const cacheGetResults = await this.cache.get(cacheKey, () =>
			this.subscriptionService.getEntryData({
				id: data.id,
				withDeleted,
			}),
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

		const existingEntry = await this.subscriptionService.findById(
			data.id,
			false,
		);

		const entry = await this.subscriptionService.updateData(
			existingEntry,
			data,
		);

		res.locals.output.message(lang('subscription.success.update'));
		res.locals.output.data(entry);

		res.json(res.locals.output);
	});

	public delete = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canDelete(res.locals.auth);

		const data = this.validate(this.validator.delete, req.params, res);

		await this.subscriptionService.delete(data.id);

		res.locals.output.message(lang('subscription.success.delete'));

		res.json(res.locals.output);
	});

	public restore = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canRestore(res.locals.auth);

		const data = this.validate(this.validator.restore, req.params, res);

		await this.subscriptionService.restore(data.id);

		res.locals.output.message(lang('subscription.success.restore'));

		res.json(res.locals.output);
	});

	public find = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canFind(res.locals.auth);

		const data = this.validate(this.validator.find, req.query, res);

		const [entries, total] = await this.subscriptionService.findByFilter(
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

	/** The renewal history of one subscription - one row per collection attempt. */
	public evidence = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canRead(res.locals.auth);

		const params = this.validate(this.validator.read, req.params, res);
		const data = this.validate(this.validator.findEvidence, req.query, res);

		// A 404 for an unknown subscription, rather than an empty history that reads as "none yet"
		await this.subscriptionService.findById(
			params.id,
			this.policy.allowDeleted(res.locals.auth),
		);

		const [entries, total] = await this.subscriptionService.findEvidence(
			params.id,
			data,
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

	public cancel = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canUpdate(res.locals.auth);

		const data = this.validate(
			this.validator.cancel,
			{
				...req.body,
				id: req.params.id,
			},
			res,
		);

		const existingEntry = await this.subscriptionService.findById(
			data.id,
			false,
		);

		await this.subscriptionService.cancel(
			existingEntry,
			data.at_period_end,
		);

		const entry = await this.subscriptionService.findById(data.id, false);

		res.locals.output.message(
			lang(
				entry.status === existingEntry.status
					? 'subscription.success.cancel_at_period_end'
					: 'subscription.success.cancel',
			),
		);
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

		const existingEntry = await this.subscriptionService.findById(
			data.id,
			false,
		);

		await this.subscriptionService.updateStatus(existingEntry, data.status);

		res.locals.output.message(lang('subscription.success.status_update'));

		res.json(res.locals.output);
	});
}

export const subscriptionController = new SubscriptionController(
	subscriptionPolicy,
	new SubscriptionValidator('subscription'),
	cacheProvider,
	subscriptionService,
);
