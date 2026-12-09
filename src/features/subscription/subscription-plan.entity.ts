import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import type ProductVariantEntity from '@/features/product/product-variant.entity';
import { EntityAbstract } from '@/shared/abstracts/entity.abstract';
import type { StatusTransitions } from '@/shared/types/common.type';
import type { EntityId } from '@/shared/types/entity-id.type';

export const SubscriptionIntervalUnitEnum = {
	DAY: 'day',
	WEEK: 'week',
	MONTH: 'month',
	YEAR: 'year',
} as const;

export type SubscriptionIntervalUnit =
	(typeof SubscriptionIntervalUnitEnum)[keyof typeof SubscriptionIntervalUnitEnum];

/**
 * - `draft` - being set up: no order starts a subscription on it, and neither can an operator
 * - `active` - a confirmed order holding the variant starts a subscription
 * - `inactive` - withdrawn from sale: orders start nothing, the running subscriptions keep
 *   renewing, and an operator can still start one by hand
 */
export const SubscriptionPlanStatusEnum = {
	DRAFT: 'draft',
	ACTIVE: 'active',
	INACTIVE: 'inactive',
} as const;

export type SubscriptionPlanStatus =
	(typeof SubscriptionPlanStatusEnum)[keyof typeof SubscriptionPlanStatusEnum];

/** A plan never goes back to `draft` once offered - it is withdrawn with `inactive` instead. */
export const STATUS_TRANSITIONS: StatusTransitions<SubscriptionPlanStatus> = {
	[SubscriptionPlanStatusEnum.DRAFT]: [SubscriptionPlanStatusEnum.ACTIVE],
	[SubscriptionPlanStatusEnum.ACTIVE]: [SubscriptionPlanStatusEnum.INACTIVE],
	[SubscriptionPlanStatusEnum.INACTIVE]: [SubscriptionPlanStatusEnum.ACTIVE],
};

const ENTITY_TABLE_NAME = 'subscription_plan';

/**
 * The recurring terms a product variant is sold under: how often it renews, and how an unpaid
 * renewal is chased before the subscription lapses.
 *
 * **No price here.** What a plan costs lives where every other price does - `product_price`, per
 * variant and currency - because ordering the variant *is* buying the first period: it is an
 * ordinary order line, priced by checkout and billed on the order's own document. A second price on
 * the plan would be one the first period never charges and that drifts from the catalog. The
 * subscription copies the figure off that order line, and renewals bill at the copy.
 *
 * **Digital products and services only.** A renewal raises a `subscription` invoice and nothing
 * else - no delivery, no stock reservation, no shipping fee - so a plan on a `physical` product
 * would bill every period and ship once. `SubscriptionPlanService` refuses one on create, restore
 * and activation, and leaves it out when an order starts subscriptions, since the product's `type`
 * can still change after the plan is made.
 *
 * One live plan per variant (`IDX_subscription_plan_variant_id`), so a variant names its plan
 * unambiguously when an order is confirmed. A monthly and a yearly plan of one product are two
 * variants.
 *
 * `grace_period`, `retry_count` and `retry_interval` are defaults: each subscription copies them
 * when it starts, so editing a plan moves no subscription already running on it. `status` decides
 * whether new ones start (`SubscriptionPlanStatusEnum`); the existing ones keep renewing whatever
 * it is.
 */
@Entity({
	name: ENTITY_TABLE_NAME,
	schema: 'public',
	comment: 'Recurring terms a product variant is sold under',
})
@Check(`(interval_count > 0)`)
@Check(`(grace_period >= 0)`)
@Check(`(retry_count >= 0)`)
@Check(`(retry_interval > 0)`)
export default class SubscriptionPlanEntity extends EntityAbstract {
	static readonly NAME: string = ENTITY_TABLE_NAME;
	static readonly HAS_CACHE: boolean = true;

	@Column('uuid', { nullable: false })
	@Index('IDX_subscription_plan_variant_id', {
		unique: true,
		where: 'deleted_at IS NULL',
	})
	variant_id!: EntityId;

	@Column({
		type: 'enum',
		enum: SubscriptionIntervalUnitEnum,
		nullable: false,
	})
	interval_unit!: SubscriptionIntervalUnit;

	@Column('smallint', {
		nullable: false,
		comment:
			'How many `interval_unit` one period lasts - 3 x month is a quarter',
	})
	interval_count!: number;

	@Column('smallint', {
		nullable: false,
		default: 0,
		comment:
			'Days past the period end a subscription with an unpaid renewal keeps its access',
	})
	grace_period!: number;

	@Column('smallint', {
		nullable: false,
		default: 3,
		comment:
			'Retries after the first collection attempt before an unpaid renewal lapses',
	})
	retry_count!: number;

	@Column('smallint', {
		nullable: false,
		default: 2,
		comment: 'Days between collection attempts',
	})
	retry_interval!: number;

	@Column({
		type: 'enum',
		enum: SubscriptionPlanStatusEnum,
		default: SubscriptionPlanStatusEnum.DRAFT,
		nullable: false,
		comment:
			'Whether ordering the variant starts a new subscription - `active` only',
	})
	status!: SubscriptionPlanStatus;

	// RELATIONS
	@ManyToOne('ProductVariantEntity', {
		onDelete: 'RESTRICT',
	})
	@JoinColumn({ name: 'variant_id' })
	variant!: ProductVariantEntity;
}
