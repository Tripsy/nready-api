import { type EntityManager, In } from 'typeorm';
import dataSource from '@/config/data-source.config';
import { lang } from '@/config/message.setup';
import { CustomError, NotFoundError } from '@/exceptions';
import ProductVariantEntity from '@/features/product/product-variant.entity';
import SubscriptionPlanEntity, {
	STATUS_TRANSITIONS,
	type SubscriptionPlanStatus,
	SubscriptionPlanStatusEnum,
} from '@/features/subscription/subscription-plan.entity';
import { getSubscriptionPlanRepository } from '@/features/subscription/subscription-plan.repository';
import {
	paramsUpdateList,
	type SubscriptionPlanValidator,
} from '@/features/subscription/subscription-plan.validator';
import { pickValuesFromObject } from '@/helpers/objects.helper';
import RepositoryAbstract from '@/shared/abstracts/repository.abstract';
import {
	assertValidStatusTransition,
	cleanEntityCache,
} from '@/shared/abstracts/service.abstract';
import type { EntityId } from '@/shared/types/entity-id.type';
import type { ValidatorOutput } from '@/shared/types/mock.type';

/**
 * The recurring terms a variant is sold under - see `subscription-plan.entity.ts`.
 *
 * Editing a plan moves no running subscription: each copied its terms when it started. What a
 * plan edit does change is every subscription started from now on.
 */
export class SubscriptionPlanService {
	constructor(
		private repository: ReturnType<typeof getSubscriptionPlanRepository>,
	) {}

	/**
	 * @description Used in `create` method from controller
	 *
	 * One live plan per variant (`IDX_subscription_plan_variant_id`): the variant has to name its
	 * plan unambiguously when an order is confirmed. Checked first for a readable 409, and the
	 * insert's own violation answers the same when two requests race past the check.
	 */
	public async create(
		data: ValidatorOutput<SubscriptionPlanValidator, 'create'>,
	): Promise<SubscriptionPlanEntity> {
		await this.assertVariantExists(data.variant_id);
		await this.assertVariantFree(data.variant_id);

		try {
			return await this.repository.save(
				this.repository.create({
					variant_id: data.variant_id,
					interval_unit: data.interval_unit,
					interval_count: data.interval_count,
					grace_period: data.grace_period,
					retry_count: data.retry_count,
					retry_interval: data.retry_interval,
					// Set up first, offered through the status route
					status: SubscriptionPlanStatusEnum.DRAFT,
				}),
			);
		} catch (error) {
			if (RepositoryAbstract.isUniqueViolation(error)) {
				throw new CustomError(
					409,
					lang('subscription.error.plan_already_exists'),
				);
			}

			throw error;
		}
	}

	/** @description Used in `update` method from controller */
	public async updateData(
		entry: SubscriptionPlanEntity,
		data: ValidatorOutput<SubscriptionPlanValidator, 'update'>,
	): Promise<SubscriptionPlanEntity> {
		Object.assign(entry, pickValuesFromObject(data, paramsUpdateList));

		const saved = await this.repository.save(entry);

		await cleanEntityCache(SubscriptionPlanEntity, saved.id);

		return saved;
	}

	/**
	 * @description Used in `statusUpdate` method from controller
	 *
	 * Moves no subscription: the running ones renew on what they copied, whatever the plan's
	 * status. Only the confirmed orders still to come read it.
	 */
	public async updateStatus(
		entry: SubscriptionPlanEntity,
		newStatus: SubscriptionPlanStatus,
	): Promise<void> {
		assertValidStatusTransition(
			STATUS_TRANSITIONS,
			entry.status,
			newStatus,
		);

		entry.status = newStatus;

		await this.repository.save(entry);

		await cleanEntityCache(SubscriptionPlanEntity, entry.id);
	}

	/**
	 * A soft delete only: the subscriptions started from the plan keep naming it, and keep
	 * renewing on the terms they copied. The variant stops starting new ones.
	 */
	public async delete(id: EntityId): Promise<void> {
		await this.repository.createQuery().filterById(id).delete();
	}

	/**
	 * The unique index is partial, so deleting a plan frees its variant for another. Restoring
	 * the first then collides - answered here as the 409 `create` gives, not as a masked 500.
	 */
	public async restore(id: EntityId): Promise<void> {
		const entry = await this.findById(id, true);

		await this.assertVariantFree(entry.variant_id, entry.id);

		await this.repository.createQuery().filterById(id).restore();
	}

	public findById(
		id: EntityId,
		withDeleted: boolean,
	): Promise<SubscriptionPlanEntity> {
		return this.repository
			.createQuery()
			.filterById(id)
			.withDeleted(withDeleted)
			.firstOrFail();
	}

	/**
	 * @description Used when an order is confirmed and by the manual create of a subscription
	 *
	 * The live plans of these variants in the given statuses, by variant id. A confirmed order
	 * asks for `active` ones only. An operator starting a subscription by hand also takes an
	 * `inactive` plan - making an exception is the point of doing it there - but never a `draft`,
	 * which is not ready to sell.
	 */
	public async findByVariantIds(
		variantIds: readonly EntityId[],
		statuses: readonly SubscriptionPlanStatus[],
		manager: EntityManager = dataSource.manager,
	): Promise<Map<EntityId, SubscriptionPlanEntity>> {
		if (variantIds.length === 0) {
			return new Map();
		}

		const plans = await manager.getRepository(SubscriptionPlanEntity).find({
			where: {
				variant_id: In([...variantIds]),
				status: In([...statuses]),
			},
		});

		return new Map(plans.map((plan) => [plan.variant_id, plan]));
	}

	/** @description Used in `find` method from controller */
	public findByFilter(
		data: ValidatorOutput<SubscriptionPlanValidator, 'find'>,
		withDeleted: boolean,
	) {
		return this.repository
			.createQuery()
			.join('subscription_plan.variant', 'variant', 'LEFT')
			.select([
				'subscription_plan.id',
				'subscription_plan.variant_id',
				'subscription_plan.interval_unit',
				'subscription_plan.interval_count',
				'subscription_plan.grace_period',
				'subscription_plan.retry_count',
				'subscription_plan.retry_interval',
				'subscription_plan.status',
				'subscription_plan.created_at',
				'subscription_plan.updated_at',
				'subscription_plan.deleted_at',

				'variant.id',
				'variant.product_id',
				'variant.sku',
			])
			.filterById(data.filter.id)
			.filterBy('subscription_plan.variant_id', data.filter.variant_id)
			.filterBy(
				'subscription_plan.interval_unit',
				data.filter.interval_unit,
			)
			.filterBy('subscription_plan.status', data.filter.status)
			.filterByTerm(data.filter.term)
			.withDeleted(withDeleted && data.filter.is_deleted)
			.orderBy(data.order_by, data.direction)
			.pagination(data.page, data.limit)
			.all(true);
	}

	private async assertVariantExists(variantId: EntityId): Promise<void> {
		const exists = await dataSource
			.getRepository(ProductVariantEntity)
			.exists({ where: { id: variantId } });

		if (!exists) {
			throw new NotFoundError(
				lang('subscription.error.variant_not_found'),
			);
		}
	}

	/** Refuses when another live plan already holds the variant. */
	private async assertVariantFree(
		variantId: EntityId,
		withoutId?: EntityId,
	): Promise<void> {
		const query = this.repository
			.createQuery()
			.filterBy('variant_id', variantId);

		if (withoutId) {
			query.filterBy('id', withoutId, '!=');
		}

		if (await query.first()) {
			throw new CustomError(
				409,
				lang('subscription.error.plan_already_exists'),
			);
		}
	}
}

export const subscriptionPlanService = new SubscriptionPlanService(
	getSubscriptionPlanRepository(),
);
