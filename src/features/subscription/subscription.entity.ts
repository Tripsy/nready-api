import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import type InvoiceEntity from '@/features/invoice/invoice.entity';
import type OrderEntity from '@/features/order/order.entity';
import type OrderLineEntity from '@/features/order/order-line.entity';
import type SubscriptionPlanEntity from '@/features/subscription/subscription-plan.entity';
import {
	type SubscriptionIntervalUnit,
	SubscriptionIntervalUnitEnum,
} from '@/features/subscription/subscription-plan.entity';
import type UserEntity from '@/features/user/user.entity';
import { EntityAbstract } from '@/shared/abstracts/entity.abstract';
import { numericTransformer } from '@/shared/transformers/numeric.transformer';
import type { StatusTransitions } from '@/shared/types/common.type';
import type { EntityId } from '@/shared/types/entity-id.type';

export const SubscriptionStatusEnum = {
	ACTIVE: 'active', // Running - renewing, or collecting an unpaid renewal inside its window
	PAUSED: 'paused', // Held by an operator; nothing is billed and the period is frozen
	CANCELED: 'canceled', // Ended on request - by an operator at once, or at the period end once auto-renew is off
	EXPIRED: 'expired', // Ended because a renewal went unpaid past its retries and grace period
} as const;

export type SubscriptionStatus =
	(typeof SubscriptionStatusEnum)[keyof typeof SubscriptionStatusEnum];

/**
 * Allowed status transition configuration.
 *
 * `canceled` and `expired` are final: a lapsed customer subscribes again through a new order, which
 * starts a new subscription with its own reference and terms.
 */
export const STATUS_TRANSITIONS: StatusTransitions<SubscriptionStatus> = {
	[SubscriptionStatusEnum.ACTIVE]: [
		SubscriptionStatusEnum.PAUSED,
		SubscriptionStatusEnum.CANCELED,
		SubscriptionStatusEnum.EXPIRED,
	],
	[SubscriptionStatusEnum.PAUSED]: [
		SubscriptionStatusEnum.ACTIVE,
		SubscriptionStatusEnum.CANCELED,
	],
	[SubscriptionStatusEnum.CANCELED]: [
		// Allow nothing
	],
	[SubscriptionStatusEnum.EXPIRED]: [
		// Allow nothing
	],
};

/**
 * The moves the status route takes: pausing and resuming. Canceling has an action of its own
 * (`SubscriptionService.cancel`), since it may wait for the period end; `expired` is reached only
 * by the renewal cron, when a renewal goes unpaid.
 */
export const MANUAL_STATUSES = [
	SubscriptionStatusEnum.ACTIVE,
	SubscriptionStatusEnum.PAUSED,
] as const;

const ENTITY_TABLE_NAME = 'subscription';

/**
 * One recurring purchase: the order line that bought a plan's variant, and the terms it renews
 * under from then on.
 *
 * **Keyed on the order line, not the order** (`IDX_subscription_order_line_id`): one order may buy
 * two plans, and each runs - and lapses - on its own. `order_id` is kept beside it because the
 * renewal documents are raised against that order (`invoice_source` names the subscription, and
 * the invoice's client is the order's).
 *
 * **The terms are a copy, taken when the subscription starts.** `price`, `currency`, `vat_rate`,
 * `quantity` and the interval come off the order line and the plan, and renewals bill at them, so a
 * later catalog or plan change moves no running subscription. `price` is the line's unit price
 * before discount: a promotion taken on the first period is not carried into every renewal. An
 * operator may edit the copy.
 *
 * **The renewal cycle**, run by the renewal cron:
 * - at `next_billing_at` (the period end) a `subscription` invoice is raised for the next period
 *   and issued - the first collection attempt; `renewal_invoice_id` holds it until it is settled
 * - fully paid → the period moves forward from the old end, with no gap, `retry_attempts` resets
 *   and a `success` evidence row is written
 * - unpaid → a `failed` evidence row and `retry_attempts + 1`, then a retry every
 *   `retry_interval` days - `retry_count` of them after the first attempt
 * - `expired` only once **both** every retry has failed **and** `grace_period` days past the
 *   period end have run out; until then the subscription stays `active` and keeps its access
 *
 * `auto_renew` off raises no renewal: the subscription moves to `canceled` at `current_period_end`.
 * `grace_period`, `retry_count` and `retry_interval` are copied from the plan.
 */
@Entity({
	name: ENTITY_TABLE_NAME,
	schema: 'public',
	comment: 'Recurring subscriptions started from an order line',
})
// Series plus sequential number, matching `order`, `invoice` and `grn`
@Index('IDX_subscription_ref', ['ref_code', 'ref_number'], {
	unique: true,
	where: 'deleted_at IS NULL',
})
// Renewal cron: the rows due a renewal or a collection attempt
@Index('IDX_subscription_next_billing_at', ['next_billing_at'], {
	where: `status = 'active' AND deleted_at IS NULL`,
})
// Renewal cron: the rows whose period has ended - lapse, cancel at period end
@Index('IDX_subscription_current_period_end', ['current_period_end'], {
	where: `status = 'active' AND deleted_at IS NULL`,
})
// The access check reads (user_id, status), never user_id alone; it also serves the foreign key
@Index('IDX_subscription_user_id', ['user_id', 'status'])
@Check(`(price >= 0)`)
@Check(`(quantity > 0)`)
@Check(`(interval_count > 0)`)
@Check(`(current_period_end > current_period_start)`)
@Check(`(grace_period >= 0)`)
@Check(`(retry_count >= 0)`)
@Check(`(retry_interval > 0)`)
@Check(`(retry_attempts >= 0)`)
export default class SubscriptionEntity extends EntityAbstract {
	static readonly NAME: string = ENTITY_TABLE_NAME;
	static readonly HAS_CACHE: boolean = true;

	@Column('uuid', { nullable: false })
	@Index('IDX_subscription_order_id')
	order_id!: EntityId;

	@Column('uuid', { nullable: false })
	@Index('IDX_subscription_order_line_id', {
		unique: true,
		where: 'deleted_at IS NULL',
	})
	order_line_id!: EntityId;

	@Column('uuid', { nullable: false })
	@Index('IDX_subscription_plan_id')
	plan_id!: EntityId;

	@Column('uuid', {
		nullable: true,
		comment: 'When subscription is assigned to a user (virtual services)',
	})
	user_id!: EntityId | null;

	@Column('varchar', {
		length: 10,
		nullable: false,
		comment: 'Series code allocated from document_series, e.g. S',
	})
	ref_code!: string;

	@Column('int', {
		nullable: false,
		comment: 'Sequential number within the series',
	})
	ref_number!: number;

	@Column({
		type: 'enum',
		enum: SubscriptionStatusEnum,
		default: SubscriptionStatusEnum.ACTIVE,
		nullable: false,
	})
	@Index('IDX_subscription_status')
	status!: SubscriptionStatus;

	// TERMS - copied from the order line and the plan when the subscription starts
	@Column('decimal', {
		precision: 12,
		scale: 2,
		nullable: false,
		comment: 'Unit price excluding VAT, before discount, in `currency`',
		transformer: numericTransformer,
	})
	price!: number;

	@Column('char', {
		length: 3,
		nullable: false,
		default: 'RON',
	})
	currency!: string;

	@Column('decimal', {
		precision: 5,
		scale: 2,
		nullable: false,
		transformer: numericTransformer,
	})
	vat_rate!: number;

	@Column('numeric', {
		precision: 12,
		scale: 2,
		nullable: false,
		transformer: numericTransformer,
	})
	quantity!: number;

	@Column({
		type: 'enum',
		enum: SubscriptionIntervalUnitEnum,
		nullable: false,
	})
	interval_unit!: SubscriptionIntervalUnit;

	@Column('smallint', { nullable: false })
	interval_count!: number;

	// PERIOD
	@Column('timestamp', { nullable: false })
	current_period_start!: Date;

	@Column('timestamp', {
		nullable: false,
		comment:
			'End of the paid period; access runs to here plus grace_period',
	})
	current_period_end!: Date;

	@Column('timestamp', {
		nullable: true,
		comment:
			'Next renewal or collection attempt; null when nothing is due (auto-renew off, paused, ended)',
	})
	next_billing_at!: Date | null;

	@Column('timestamp', {
		nullable: true,
		comment:
			'When the cancel was asked for; the subscription may run to its period end',
	})
	canceled_at!: Date | null;

	@Column('timestamp', {
		nullable: true,
		comment: 'When the subscription stopped - canceled or expired',
	})
	ended_at!: Date | null;

	// RENEWAL
	@Column('boolean', {
		nullable: false,
		default: true,
		comment: 'Whether the subscription renews automatically',
	})
	auto_renew!: boolean;

	@Column('uuid', {
		nullable: true,
		comment:
			'The renewal document raised for the next period, until it is settled',
	})
	@Index('IDX_subscription_renewal_invoice_id')
	renewal_invoice_id!: EntityId | null;

	@Column('smallint', {
		nullable: false,
		default: 0,
		comment: 'Days past the period end an unpaid renewal keeps its access',
	})
	grace_period!: number;

	@Column('smallint', {
		nullable: false,
		comment:
			'Retries after the first collection attempt before an unpaid renewal lapses',
	})
	retry_count!: number;

	@Column('smallint', {
		nullable: false,
		comment: 'Days between collection attempts',
	})
	retry_interval!: number;

	@Column('smallint', {
		nullable: false,
		default: 0,
		comment: 'Collection attempts made for the current renewal',
	})
	retry_attempts!: number;

	@Column('text', { nullable: true })
	notes!: string | null;

	@Column('jsonb', {
		nullable: true,
		comment: 'Reserved column for future use',
	})
	details!: Record<string, string | number | boolean> | null;

	// RELATIONS
	@ManyToOne('OrderEntity', {
		onDelete: 'RESTRICT',
	})
	@JoinColumn({ name: 'order_id' })
	order!: OrderEntity;

	@ManyToOne('OrderLineEntity', {
		onDelete: 'RESTRICT',
	})
	@JoinColumn({ name: 'order_line_id' })
	order_line!: OrderLineEntity;

	@ManyToOne('SubscriptionPlanEntity', {
		onDelete: 'RESTRICT',
	})
	@JoinColumn({ name: 'plan_id' })
	plan!: SubscriptionPlanEntity;

	// The link is optional, so losing the user must not take the billing history with it
	@ManyToOne('UserEntity', {
		onDelete: 'SET NULL',
	})
	@JoinColumn({ name: 'user_id' })
	user?: UserEntity | null;

	// A pointer only - the evidence rows are the audit trail - so it must not block removing the
	// document. A canceled draft stays in place; the cron reads its status and raises a new one
	@ManyToOne('InvoiceEntity', {
		onDelete: 'SET NULL',
	})
	@JoinColumn({ name: 'renewal_invoice_id' })
	renewal_invoice?: InvoiceEntity | null;
}
