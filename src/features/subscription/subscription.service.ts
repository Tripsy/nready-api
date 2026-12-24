import { type EntityManager, In } from 'typeorm';
import dataSource from '@/config/data-source.config';
import { lang } from '@/config/message.setup';
import { CustomError, NotFoundError } from '@/exceptions';
import ClientEntity from '@/features/client/client.entity';
import { DocumentTypeEnum } from '@/features/document-series/document-series.entity';
import {
	type DocumentSeriesService,
	documentSeriesService,
} from '@/features/document-series/document-series.service';
import type { BillableSource } from '@/features/invoice/invoice.hooks';
import {
	toInvoiceLineOptions,
	withoutOptionAmounts,
} from '@/features/invoice/invoice-line-option.helper';
import OrderEntity, { OrderStatusEnum } from '@/features/order/order.entity';
import { orderService } from '@/features/order/order.service';
import OrderLineEntity from '@/features/order/order-line.entity';
import SubscriptionEntity, {
	STATUS_TRANSITIONS,
	type SubscriptionStatus,
	SubscriptionStatusEnum,
} from '@/features/subscription/subscription.entity';
import { getSubscriptionRepository } from '@/features/subscription/subscription.repository';
import {
	paramsUpdateList,
	type SubscriptionValidator,
} from '@/features/subscription/subscription.validator';
import { getSubscriptionEvidenceRepository } from '@/features/subscription/subscription-evidence.repository';
import type SubscriptionPlanEntity from '@/features/subscription/subscription-plan.entity';
import { SubscriptionPlanStatusEnum } from '@/features/subscription/subscription-plan.entity';
import {
	type SubscriptionPlanService,
	subscriptionPlanService,
} from '@/features/subscription/subscription-plan.service';
import { addCalendarInterval, formatDate } from '@/helpers/date.helper';
import { pickValuesFromObject } from '@/helpers/objects.helper';
import {
	assertValidStatusTransition,
	cleanEntityCache,
	cleanEntityCacheMany,
} from '@/shared/abstracts/service.abstract';
import type { EntityId } from '@/shared/types/entity-id.type';
import type { ValidatorOutput } from '@/shared/types/mock.type';

/**
 * An order a subscription may start from: accepted by the business. A pending order is still
 * editable - its lines may be rewritten under the subscription - and a canceled one bought nothing.
 */
const SUBSCRIBABLE_ORDER_STATUSES: readonly string[] = [
	OrderStatusEnum.CONFIRMED,
	OrderStatusEnum.COMPLETED,
];

/** A subscription that has stopped for good - `STATUS_TRANSITIONS` gives neither a move. */
const ENDED_STATUSES: readonly SubscriptionStatus[] = [
	SubscriptionStatusEnum.CANCELED,
	SubscriptionStatusEnum.EXPIRED,
];

/** The next period of a subscription: the one a renewal document bills. */
export type SubscriptionPeriod = {
	start: Date;
	end: Date;
};

/**
 * Starting, editing and ending subscriptions - see `subscription.entity.ts` for the model. The
 * renewal cycle itself is `SubscriptionRenewalService`.
 *
 * Every write that changes what a renewal reads - status, `auto_renew`, the period - recomputes
 * `next_billing_at` in the same save, so the cron's partial index only ever holds rows that are
 * really due.
 */
export class SubscriptionService {
	constructor(
		private repository: ReturnType<typeof getSubscriptionRepository>,
		private evidenceRepository: ReturnType<
			typeof getSubscriptionEvidenceRepository
		>,
		private planService: SubscriptionPlanService,
		private documentSeriesService: DocumentSeriesService,
	) {}

	/**
	 * @description Used in `create` method from controller
	 *
	 * An operator starting a subscription by hand from an order line - one the confirm hook left
	 * alone because its plan was switched off, or one sold before the plan existed. The variant
	 * still has to have a live plan: that is where the interval comes from.
	 */
	public async create(
		data: ValidatorOutput<SubscriptionValidator, 'create'>,
	): Promise<SubscriptionEntity> {
		return dataSource.transaction(async (manager) => {
			const line = await manager.getRepository(OrderLineEntity).findOne({
				where: { id: data.order_line_id },
			});

			if (!line) {
				throw new NotFoundError(
					lang('subscription.error.order_line_not_found'),
				);
			}

			const order = await this.lockOrder(manager, line.order_id);

			const plan = (
				await this.planService.findByVariantIds(
					[line.variant_id],
					Object.values(SubscriptionPlanStatusEnum),
					manager,
				)
			).get(line.variant_id);

			if (!plan) {
				throw new CustomError(409, lang('subscription.error.no_plan'));
			}

			// Read in any status so a draft answers for itself rather than as a missing plan
			if (plan.status === SubscriptionPlanStatusEnum.DRAFT) {
				throw new CustomError(
					409,
					lang('subscription.error.plan_draft'),
				);
			}

			const existing = await this.findLiveByOrderLines(manager, [
				line.id,
			]);

			if (existing.size > 0) {
				throw new CustomError(
					409,
					lang('subscription.error.already_exists'),
				);
			}

			return this.startWithin(manager, {
				line: line,
				plan: plan,
				userId:
					data.user_id ??
					(await this.findClientUserId(manager, order.client_id)),
				startAt: data.start_at ?? new Date(),
				autoRenew: data.auto_renew ?? true,
				notes: data.notes ?? null,
			});
		});
	}

	/**
	 * @description Used when an order is confirmed - `subscription.bootstrap.ts`
	 *
	 * Starts one subscription per line of the order whose variant has an active plan, the period
	 * running from now. Safe to repeat: a line already holding a live subscription is skipped, and
	 * the order row is locked for the whole pass, so a second confirm arriving at once waits and
	 * then finds the first one's rows.
	 *
	 * Returns what it started; an order with no plan in it starts nothing.
	 */
	public async startForOrder(
		orderId: EntityId,
	): Promise<SubscriptionEntity[]> {
		return dataSource.transaction(async (manager) => {
			const order = await this.lockOrder(manager, orderId);

			const lines = await manager.getRepository(OrderLineEntity).find({
				where: { order_id: orderId },
			});

			const plans = await this.planService.findByVariantIds(
				lines.map((line) => line.variant_id),
				[SubscriptionPlanStatusEnum.ACTIVE],
				manager,
			);

			const subscribable = lines.filter((line) =>
				plans.has(line.variant_id),
			);

			if (subscribable.length === 0) {
				return [];
			}

			const existing = await this.findLiveByOrderLines(
				manager,
				subscribable.map((line) => line.id),
			);

			const userId = await this.findClientUserId(
				manager,
				order.client_id,
			);
			const startAt = new Date();
			const started: SubscriptionEntity[] = [];

			for (const line of subscribable) {
				const plan = plans.get(line.variant_id);

				if (!plan || existing.has(line.id)) {
					continue;
				}

				started.push(
					await this.startWithin(manager, {
						line: line,
						plan: plan,
						userId: userId,
						startAt: startAt,
						autoRenew: true,
						notes: null,
					}),
				);
			}

			return started;
		});
	}

	/**
	 * Writes one subscription, its terms copied off the line and the plan - used by `create`,
	 * `startForOrder` and the demo seed.
	 *
	 * `price` is the line's unit price before discount (`order_line.price`, option deltas already
	 * folded in): a promotion on the first period is not carried into every renewal. The number is
	 * allocated in the caller's transaction, so a subscription that fails to write gives it back.
	 *
	 * Checks nothing: the order's status, the line's existing subscription and the plan are the
	 * caller's to have settled - `create` and `startForOrder` both do, under the order's lock.
	 */
	public async startWithin(
		manager: EntityManager,
		input: {
			line: OrderLineEntity;
			plan: SubscriptionPlanEntity;
			userId: EntityId | null;
			startAt: Date;
			autoRenew: boolean;
			notes: string | null;
		},
	): Promise<SubscriptionEntity> {
		const { line, plan } = input;

		const periodEnd = addCalendarInterval(
			input.startAt,
			plan.interval_unit,
			plan.interval_count,
		);

		const reference = await this.documentSeriesService.allocate(
			manager,
			DocumentTypeEnum.SUBSCRIPTION,
		);

		return manager.save(
			manager.create(SubscriptionEntity, {
				order_id: line.order_id,
				order_line_id: line.id,
				plan_id: plan.id,
				user_id: input.userId,
				ref_code: reference.code,
				ref_number: reference.number,
				status: SubscriptionStatusEnum.ACTIVE,
				price: Number(line.price),
				currency: line.currency,
				vat_rate: Number(line.vat_rate),
				quantity: Number(line.quantity),
				interval_unit: plan.interval_unit,
				interval_count: plan.interval_count,
				current_period_start: input.startAt,
				current_period_end: periodEnd,
				next_billing_at: input.autoRenew ? periodEnd : null,
				canceled_at: null,
				ended_at: null,
				auto_renew: input.autoRenew,
				renewal_invoice_id: null,
				grace_period: plan.grace_period,
				retry_count: plan.retry_count,
				retry_interval: plan.retry_interval,
				retry_attempts: 0,
				notes: input.notes,
				details: null,
			}),
		);
	}

	/**
	 * @description Used in `update` method from controller
	 *
	 * The terms take effect from the next renewal: a document already raised keeps the figures it
	 * was raised with. An ended subscription takes only `notes` - nothing it holds is read again.
	 *
	 * `auto_renew` decides whether the period end raises a renewal, so turning it moves
	 * `next_billing_at` with it - unless a renewal is already being collected, which runs its course
	 * either way. Turning it back on also withdraws a cancel waiting for the period end.
	 */
	public async updateData(
		entry: SubscriptionEntity,
		data: ValidatorOutput<SubscriptionValidator, 'update'>,
	): Promise<SubscriptionEntity> {
		const saved = await dataSource.transaction(async (manager) => {
			const current = await this.lockEntry(manager, entry);

			const changes = pickValuesFromObject(data, paramsUpdateList);

			if (
				this.isEnded(current) &&
				Object.keys(changes).some((key) => key !== 'notes')
			) {
				throw new CustomError(
					409,
					lang('subscription.error.ended_locked'),
				);
			}

			Object.assign(current, changes);

			if (data.auto_renew !== undefined && !current.renewal_invoice_id) {
				current.next_billing_at = this.resolveNextBillingAt(current);

				if (current.auto_renew) {
					current.canceled_at = null;
				}
			}

			return manager.save(current);
		});

		await cleanEntityCache(SubscriptionEntity, saved.id);

		return saved;
	}

	/**
	 * @description Used in `statusUpdate` method from controller - pause and resume
	 *
	 * Paused, nothing is billed and the subscription grants no access. A renewal already being
	 * collected keeps its document and is picked up again on resume.
	 *
	 * Resuming a subscription whose period ran out while it was paused closes that period at the
	 * resume and renews straight away: the time spent paused is neither granted nor billed. One
	 * resumed with a renewal open goes straight back to collecting it, on the period it names.
	 */
	public async updateStatus(
		entry: SubscriptionEntity,
		newStatus: SubscriptionStatus,
	): Promise<void> {
		await dataSource.transaction(async (manager) => {
			const current = await this.lockEntry(manager, entry);

			assertValidStatusTransition(
				STATUS_TRANSITIONS,
				current.status,
				newStatus,
			);

			current.status = newStatus;

			if (newStatus === SubscriptionStatusEnum.PAUSED) {
				current.next_billing_at = null;
			}

			if (newStatus === SubscriptionStatusEnum.ACTIVE) {
				const now = new Date();

				// Only with no renewal open: a document already raised bills the period from the
				// old end, and the period it extends has to be the one it names
				if (
					!current.renewal_invoice_id &&
					current.current_period_end <= now
				) {
					current.current_period_end = now;
				}

				current.next_billing_at = current.renewal_invoice_id
					? now
					: this.resolveNextBillingAt(current);
			}

			await manager.save(current);
		});

		await cleanEntityCache(SubscriptionEntity, entry.id);
	}

	/**
	 * @description Used in `cancel` method from controller
	 *
	 * `atPeriodEnd` lets the paid period run out: renewal stops and the renewal cron moves the
	 * subscription to `canceled` at `current_period_end`. It falls back to ending now when there is
	 * nothing left to run out - the subscription is paused, or the period has already ended and a
	 * renewal is being collected.
	 *
	 * A renewal document already issued is left as it is: it is a claim on the client, taken back
	 * only by a reversal, which is the operator's call.
	 */
	public async cancel(
		entry: SubscriptionEntity,
		atPeriodEnd: boolean,
	): Promise<void> {
		await dataSource.transaction(async (manager) => {
			const current = await this.lockEntry(manager, entry);

			assertValidStatusTransition(
				STATUS_TRANSITIONS,
				current.status,
				SubscriptionStatusEnum.CANCELED,
			);

			const now = new Date();

			const runsOut =
				atPeriodEnd &&
				current.status === SubscriptionStatusEnum.ACTIVE &&
				!current.renewal_invoice_id &&
				current.current_period_end > now;

			current.canceled_at = now;
			current.next_billing_at = null;

			if (runsOut) {
				current.auto_renew = false;
			} else {
				current.status = SubscriptionStatusEnum.CANCELED;
				current.ended_at = now;
			}

			await manager.save(current);
		});

		await cleanEntityCache(SubscriptionEntity, entry.id);
	}

	/**
	 * Only an ended subscription may be deleted: a running one would stop renewing without a word,
	 * and the client would keep the access a status check grants.
	 */
	public async delete(id: EntityId): Promise<void> {
		const entry = await this.findById(id, false);

		if (!this.isEnded(entry)) {
			throw new CustomError(
				409,
				lang('subscription.error.delete_running'),
			);
		}

		await this.repository.createQuery().filterById(id).delete();
	}

	/**
	 * The order-line index is partial, so a deleted subscription frees its line for another.
	 * Restoring the first then collides - answered as a 409, not a masked 500.
	 */
	public async restore(id: EntityId): Promise<void> {
		const entry = await this.findById(id, true);

		const existing = await this.repository
			.createQuery()
			.filterBy('order_line_id', entry.order_line_id)
			.filterBy('id', entry.id, '!=')
			.first();

		if (existing) {
			throw new CustomError(
				409,
				lang('subscription.error.already_exists'),
			);
		}

		await this.repository.createQuery().filterById(id).restore();
	}

	public findById(
		id: EntityId,
		withDeleted: boolean,
	): Promise<SubscriptionEntity> {
		return this.repository
			.createQuery()
			.filterById(id)
			.withDeleted(withDeleted)
			.firstOrFail();
	}

	/**
	 * @description Used in `read` method from controller - the row with its order reference
	 *
	 * Cached by the controller under the subscription's id, so it joins only what never changes
	 * under it: the order's reference. The plan is left out on purpose - a plan edit drops no
	 * subscription's cache, and the row carries its own copy of the terms anyway.
	 */
	public getEntryData(data: { id: EntityId; withDeleted: boolean }) {
		return this.repository
			.createQuery()
			.join('subscription.order', 'order', 'LEFT')
			.addSelect(['order.id', 'order.ref_code', 'order.ref_number'])
			.filterById(data.id)
			.withDeleted(data.withDeleted)
			.firstOrFail();
	}

	/**
	 * @description Used in `find` method from controller
	 *
	 * Carries everything the dashboard's view and edit windows show, so they work from the row:
	 * the order's reference and the variant's SKU are joined here rather than on the cached read,
	 * where an edit to either would go stale under the subscription's key.
	 */
	public findByFilter(
		data: ValidatorOutput<SubscriptionValidator, 'find'>,
		withDeleted: boolean,
	) {
		return this.repository
			.createQuery()
			.join('subscription.order', 'order', 'LEFT')
			.join('subscription.order_line', 'order_line', 'LEFT')
			.join('order_line.variant', 'variant', 'LEFT')
			.select([
				'subscription.id',
				'subscription.order_id',
				'subscription.order_line_id',
				'subscription.plan_id',
				'subscription.user_id',
				'subscription.ref_code',
				'subscription.ref_number',
				'subscription.status',
				'subscription.price',
				'subscription.currency',
				'subscription.vat_rate',
				'subscription.quantity',
				'subscription.interval_unit',
				'subscription.interval_count',
				'subscription.current_period_start',
				'subscription.current_period_end',
				'subscription.next_billing_at',
				'subscription.canceled_at',
				'subscription.ended_at',
				'subscription.auto_renew',
				'subscription.renewal_invoice_id',
				'subscription.grace_period',
				'subscription.retry_count',
				'subscription.retry_interval',
				'subscription.retry_attempts',
				'subscription.notes',
				'subscription.created_at',
				'subscription.updated_at',
				'subscription.deleted_at',

				'order.id',
				'order.ref_code',
				'order.ref_number',

				'order_line.id',
				'order_line.variant_id',

				'variant.id',
				'variant.sku',
			])
			.filterById(data.filter.id)
			.filterBy('subscription.order_id', data.filter.order_id)
			.filterBy('subscription.plan_id', data.filter.plan_id)
			.filterBy('subscription.user_id', data.filter.user_id)
			.filterBy('subscription.status', data.filter.status)
			.filterByBoolean('subscription.auto_renew', data.filter.auto_renew)
			.filterByRange(
				'subscription.current_period_end',
				data.filter.period_end_start,
				data.filter.period_end_end,
			)
			.filterByTerm(data.filter.term)
			.withDeleted(withDeleted && data.filter.is_deleted)
			.orderBy(data.order_by, data.direction)
			.pagination(data.page, data.limit)
			.all(true);
	}

	/** @description Used in `evidence` method from controller - newest first by default */
	public findEvidence(
		subscriptionId: EntityId,
		data: ValidatorOutput<SubscriptionValidator, 'findEvidence'>,
	) {
		return this.evidenceRepository
			.createQuery()
			.filterBy('subscription_id', subscriptionId)
			.filterBy('status', data.filter.status)
			.orderBy(data.order_by, data.direction)
			.pagination(data.page, data.limit)
			.all(true);
	}

	/**
	 * @description Used by `article-access.policy.ts` - an article restricted to subscribers
	 *
	 * Whether a user holds a running subscription. `active` is the whole test: a renewal being
	 * collected keeps the subscription `active` until the cron lapses it, which is the grace the
	 * terms give. Served by `IDX_subscription_user_id` (`user_id, status`).
	 */
	public async hasActiveForUser(userId: EntityId): Promise<boolean> {
		return this.repository.exists({
			where: { user_id: userId, status: SubscriptionStatusEnum.ACTIVE },
		});
	}

	/** The period that follows the current one - what the next renewal pays for. */
	public getNextPeriod(entry: SubscriptionEntity): SubscriptionPeriod {
		return {
			start: entry.current_period_end,
			end: addCalendarInterval(
				entry.current_period_end,
				entry.interval_unit,
				entry.interval_count,
			),
		};
	}

	/**
	 * @description Used by the billable source provider - `subscription.bootstrap.ts`
	 *
	 * The subscription as `invoice` bills it: one line for the next period at the copied terms,
	 * labeled with the product, its options, the reference and the dates so the document says what it is for. Null when it
	 * is not `active` - a paused or ended subscription bills nothing, by the cron or by hand.
	 */
	public async findBillable(id: EntityId): Promise<BillableSource | null> {
		const entry = await this.repository
			.createQuery()
			.filterById(id)
			.first();

		if (!entry || entry.status !== SubscriptionStatusEnum.ACTIVE) {
			return null;
		}

		const period = this.getNextPeriod(entry);

		// The line it was sold on names the product and its options; it may be gone, or belong to
		// a product since stripped of its content
		const line = (await orderService.getLines(entry.order_id)).find(
			(row) => row.id === entry.order_line_id,
		);

		const options = toInvoiceLineOptions(line?.options, entry.price);

		// An operator may have set another price since, which the amounts would not explain
		const isPricedAsSold = line && Number(line.price) === entry.price;

		const labelVars = {
			reference: `${entry.ref_code}-${entry.ref_number}`,
			start: formatDate(period.start, 'default') ?? '',
			end: formatDate(period.end, 'default') ?? '',
		};

		return {
			id: entry.id,
			order_id: entry.order_id,
			lines: [
				{
					label: line?.label
						? lang('subscription.label.renewal_product', {
								...labelVars,
								product: line.label,
							})
						: lang('subscription.label.renewal', labelVars),
					options: isPricedAsSold
						? options
						: withoutOptionAmounts(options),
					quantity: entry.quantity,
					unit_price: entry.price,
					vat_rate: entry.vat_rate,
					discount_reduction: 0,
				},
			],
		};
	}

	/**
	 * @description Used by the billable source provider - the edit ceiling of a renewal line
	 *
	 * Capped at the copied terms, so an operator correcting a draft can bill less, never more
	 * than the subscription renews for. Read with deleted rows, so a document raised for a
	 * subscription since deleted still answers.
	 */
	public async getLineCaps(
		ids: readonly EntityId[],
	): Promise<
		Map<EntityId, { max_quantity: number; max_unit_price: number }>
	> {
		if (ids.length === 0) {
			return new Map();
		}

		const entries = await this.repository.find({
			select: { id: true, quantity: true, price: true },
			where: { id: In([...ids]) },
			withDeleted: true,
		});

		return new Map(
			entries.map((entry) => [
				entry.id,
				{ max_quantity: entry.quantity, max_unit_price: entry.price },
			]),
		);
	}

	/** Drops the cached rows of several subscriptions in one pass - the renewal cron's writes. */
	public cleanCache(ids: readonly EntityId[]): Promise<void> {
		return cleanEntityCacheMany(SubscriptionEntity, [...ids]);
	}

	/**
	 * When the next renewal falls due, for a subscription not collecting one: the period end while
	 * it renews and runs, never otherwise.
	 */
	public resolveNextBillingAt(entry: SubscriptionEntity): Date | null {
		return entry.auto_renew &&
			entry.status === SubscriptionStatusEnum.ACTIVE
			? entry.current_period_end
			: null;
	}

	private isEnded(entry: SubscriptionEntity): boolean {
		return ENDED_STATUSES.includes(entry.status);
	}

	/**
	 * Locks the row and refuses it when its status moved since the caller read it - the renewal
	 * cron may have lapsed or renewed it in between.
	 */
	private async lockEntry(
		manager: EntityManager,
		entry: SubscriptionEntity,
	): Promise<SubscriptionEntity> {
		const current = await manager
			.getRepository(SubscriptionEntity)
			.findOne({
				where: { id: entry.id },
				lock: { mode: 'pessimistic_write' },
			});

		if (!current) {
			throw new NotFoundError(lang('subscription.error.not_found'));
		}

		if (current.status !== entry.status) {
			throw new CustomError(
				409,
				lang('subscription.error.status_changed'),
			);
		}

		return current;
	}

	/** Locks the order and refuses one that has not been accepted. */
	private async lockOrder(
		manager: EntityManager,
		orderId: EntityId,
	): Promise<OrderEntity> {
		const order = await manager.getRepository(OrderEntity).findOne({
			where: { id: orderId },
			lock: { mode: 'pessimistic_write' },
		});

		if (!order) {
			throw new NotFoundError(lang('subscription.error.order_not_found'));
		}

		if (!SUBSCRIBABLE_ORDER_STATUSES.includes(order.status)) {
			throw new CustomError(
				409,
				lang('subscription.error.order_not_subscribable', {
					statuses: SUBSCRIBABLE_ORDER_STATUSES.join(', '),
				}),
			);
		}

		return order;
	}

	/** The order lines among these that already hold a live subscription. */
	private async findLiveByOrderLines(
		manager: EntityManager,
		orderLineIds: readonly EntityId[],
	): Promise<Set<EntityId>> {
		const rows = await manager.getRepository(SubscriptionEntity).find({
			select: { id: true, order_line_id: true },
			where: { order_line_id: In([...orderLineIds]) },
		});

		return new Set(rows.map((row) => row.order_line_id));
	}

	/** The account behind the order's client, which is who the subscription grants access to. */
	private async findClientUserId(
		manager: EntityManager,
		clientId: EntityId,
	): Promise<EntityId | null> {
		const client = await manager.getRepository(ClientEntity).findOne({
			select: { id: true, user_id: true },
			where: { id: clientId },
			withDeleted: true,
		});

		return client?.user_id ?? null;
	}
}

export const subscriptionService = new SubscriptionService(
	getSubscriptionRepository(),
	getSubscriptionEvidenceRepository(),
	subscriptionPlanService,
	documentSeriesService,
);
