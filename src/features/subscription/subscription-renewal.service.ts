import type { EntityManager } from 'typeorm';
import dataSource from '@/config/data-source.config';
import InvoiceEntity, {
	InvoicePaymentStatusEnum,
	InvoiceScopeEnum,
	InvoiceStatusEnum,
} from '@/features/invoice/invoice.entity';
import { invoiceService } from '@/features/invoice/invoice.service';
import { invoiceSettlementService } from '@/features/invoice/invoice-settlement.service';
import SubscriptionEntity, {
	SubscriptionStatusEnum,
} from '@/features/subscription/subscription.entity';
import {
	type SubscriptionService,
	subscriptionService,
} from '@/features/subscription/subscription.service';
import SubscriptionEvidenceEntity, {
	SubscriptionEvidenceStatusEnum,
} from '@/features/subscription/subscription-evidence.entity';
import { addCalendarInterval } from '@/helpers/date.helper';
import { getSystemLogger } from '@/providers/logger.provider';
import type { EntityId } from '@/shared/types/entity-id.type';

/**
 * Rows taken per step of one run. A run that leaves some behind finds them on the next tick - the
 * steps read by time, and what was handled has moved past it.
 */
const RUN_BATCH = 500;

export const RenewalOutcomeEnum = {
	RAISED: 'raised', // A renewal document was raised and issued, not yet paid
	RENEWED: 'renewed', // The renewal was paid and the period moved forward
	FAILED: 'failed', // A collection attempt failed; more remain
	EXPIRED: 'expired', // The last attempt failed and the grace period is over
	CANCELED: 'canceled', // Auto-renew was off and the period ran out
	SKIPPED: 'skipped', // Nothing was due by the time the row was read
	ERROR: 'error', // The step itself threw; logged, retried next run
} as const;

export type RenewalOutcome =
	(typeof RenewalOutcomeEnum)[keyof typeof RenewalOutcomeEnum];

export type RenewalRunSummary = Record<RenewalOutcome, number>;

/**
 * The renewal cycle `subscription.entity.ts` describes, run by the renewal cron. One run:
 *
 * 1. **Period ends with auto-renew off** → `canceled`, ended at the period end.
 * 2. **Renewals paid since the last run** → the period moves forward. Read by joining the open
 *    renewal document, so a payment is picked up on the next tick rather than at the next attempt.
 * 3. **Due rows** (`next_billing_at` passed) → raise and issue the renewal document, or count a
 *    collection attempt against the one already open.
 *
 * **Why polling rather than a payment event.** The only "documents settled" signal `invoice`
 * raises is `notifyOrderStateChanged`, a single-handler slot `order-settlement` owns. The delay is
 * at most one run, and the subscription stays `active` - and keeps its access - while a renewal
 * is collected, so nobody is locked out by it.
 *
 * **Each row is handled apart.** A row that throws is logged and counted, and the run goes on; it
 * is due again on the next tick. Invoice writes run in `invoice`'s own transactions, so the state
 * changes here re-read and lock the row afterwards rather than wrapping them - a row an operator
 * changed meanwhile is left as they made it.
 *
 * **No payment gateway yet.** An attempt is a check that the document is paid; nothing charges a
 * card. A gateway plugs in at `collect`, and its answer goes into `evidence.response_data`.
 */
export class SubscriptionRenewalService {
	constructor(private subscriptionService: SubscriptionService) {}

	public async run(now: Date = new Date()): Promise<RenewalRunSummary> {
		const summary: RenewalRunSummary = {
			raised: 0,
			renewed: 0,
			failed: 0,
			expired: 0,
			canceled: 0,
			skipped: 0,
			error: 0,
		};

		const touched = new Set<EntityId>();

		const handle = async (
			ids: readonly EntityId[],
			step: (id: EntityId) => Promise<RenewalOutcome>,
		): Promise<void> => {
			for (const id of ids) {
				let outcome: RenewalOutcome;

				try {
					outcome = await step(id);
				} catch (error) {
					getSystemLogger().error(
						{ err: error, subscription_id: id },
						'Subscription renewal step failed',
					);

					outcome = RenewalOutcomeEnum.ERROR;
				}

				summary[outcome]++;

				if (outcome !== RenewalOutcomeEnum.SKIPPED) {
					touched.add(id);
				}
			}
		};

		await handle(await this.findEndingIds(now), (id) =>
			this.endAtPeriodEnd(id, now),
		);

		await handle(await this.findPaidIds(), (id) => this.process(id, now));

		await handle(await this.findDueIds(now), (id) => this.process(id, now));

		await this.subscriptionService.cleanCache([...touched]);

		return summary;
	}

	/**
	 * One subscription, as it stands when read: settle the renewal it is collecting, or raise the
	 * one that is due.
	 */
	public async process(id: EntityId, now: Date): Promise<RenewalOutcome> {
		const entry = await dataSource
			.getRepository(SubscriptionEntity)
			.findOne({ where: { id: id } });

		if (!entry || entry.status !== SubscriptionStatusEnum.ACTIVE) {
			return RenewalOutcomeEnum.SKIPPED;
		}

		if (entry.renewal_invoice_id) {
			return this.collect(entry, entry.renewal_invoice_id, now);
		}

		if (
			!entry.auto_renew ||
			!entry.next_billing_at ||
			entry.next_billing_at > now
		) {
			return RenewalOutcomeEnum.SKIPPED;
		}

		return this.raise(entry, now);
	}

	/**
	 * Raises the renewal document and makes the first collection attempt on it.
	 *
	 * The draft is pinned on the row before it is issued, so an issue refused - the client's
	 * billing details, most often - leaves a draft the next attempt issues rather than a second
	 * document. A document that cannot be raised at all (the order canceled since, an invoice
	 * refused) is a failed attempt with no document, so a renewal that can never be billed still
	 * runs out its retries and lapses instead of being raised again every tick.
	 */
	private async raise(
		entry: SubscriptionEntity,
		now: Date,
	): Promise<RenewalOutcome> {
		let draftId: EntityId;

		try {
			const draft = await invoiceService.create({
				order_id: entry.order_id,
				scope: InvoiceScopeEnum.SUBSCRIPTION,
				shipping_id: undefined,
				subscription_id: entry.id,
				lines: undefined,
				due_at: undefined,
				notes: undefined,
			});

			draftId = draft.id;
		} catch (error) {
			return this.recordFailure(entry, null, describe(error), now);
		}

		await dataSource
			.getRepository(SubscriptionEntity)
			.update({ id: entry.id }, { renewal_invoice_id: draftId });

		entry.renewal_invoice_id = draftId;

		const outcome = await this.collect(entry, draftId, now, true);

		return outcome === RenewalOutcomeEnum.FAILED
			? RenewalOutcomeEnum.RAISED
			: outcome;
	}

	/**
	 * One collection attempt on the open renewal document: issue it if it is still a draft, then
	 * read whether it is paid.
	 *
	 * Outside an attempt - a paid document found by step 2 before `next_billing_at` - only a paid
	 * document moves anything; an unpaid one waits for its attempt. `force` makes the call the
	 * attempt itself, which is what raising the document is.
	 */
	private async collect(
		entry: SubscriptionEntity,
		invoiceId: EntityId,
		now: Date,
		force: boolean = false,
	): Promise<RenewalOutcome> {
		const isAttempt =
			force || (!!entry.next_billing_at && entry.next_billing_at <= now);

		let invoice = await this.readInvoice(invoiceId);

		// Canceled by an operator, or gone: let go of it, and raise a new one when renewal is on
		if (!invoice || invoice.status === InvoiceStatusEnum.CANCELED) {
			await this.releaseInvoice(entry, invoiceId);

			return entry.auto_renew && isAttempt
				? this.raise({ ...entry, renewal_invoice_id: null }, now)
				: RenewalOutcomeEnum.SKIPPED;
		}

		if (invoice.status === InvoiceStatusEnum.DRAFT) {
			if (!isAttempt) {
				return RenewalOutcomeEnum.SKIPPED;
			}

			let issued: Awaited<ReturnType<typeof invoiceService.issue>>;

			try {
				issued = await invoiceService.issue(
					await invoiceService.findById(invoiceId, false),
				);
			} catch (error) {
				return this.recordFailure(
					entry,
					invoiceId,
					describe(error),
					now,
				);
			}

			/*
			 * Money the client already holds is spread over it, so a prepaid renewal is paid now.
			 * The document stands issued whatever happens here, so a failure is logged rather than
			 * counted against the attempt - the next payment or issue spreads the money again.
			 */
			try {
				await invoiceSettlementService.afterIssued([issued]);
			} catch (error) {
				getSystemLogger().error(
					{
						err: error,
						subscription_id: entry.id,
						invoice_id: invoiceId,
					},
					'Failed to settle a subscription renewal document',
				);
			}

			invoice = await this.readInvoice(invoiceId);
		}

		if (invoice?.payment_status === InvoicePaymentStatusEnum.PAID) {
			return this.extend(entry, invoiceId);
		}

		if (!isAttempt) {
			return RenewalOutcomeEnum.SKIPPED;
		}

		return this.recordFailure(
			entry,
			invoiceId,
			invoice?.payment_status ?? InvoicePaymentStatusEnum.UNPAID,
			now,
		);
	}

	/**
	 * The renewal is paid: the next period starts where the last one ended, so a renewal paid late
	 * buys no extra days and loses none.
	 */
	private async extend(
		entry: SubscriptionEntity,
		invoiceId: EntityId,
	): Promise<RenewalOutcome> {
		return dataSource.transaction(async (manager) => {
			const current = await this.lockActive(manager, entry.id);

			if (!current || current.renewal_invoice_id !== invoiceId) {
				return RenewalOutcomeEnum.SKIPPED;
			}

			const period = this.subscriptionService.getNextPeriod(current);

			await this.writeEvidence(manager, {
				subscription_id: current.id,
				invoice_id: invoiceId,
				status: SubscriptionEvidenceStatusEnum.SUCCESS,
				attempt: current.retry_attempts + 1,
				period_end: period.end,
				fail_reason: null,
			});

			current.current_period_start = period.start;
			current.current_period_end = period.end;
			current.renewal_invoice_id = null;
			current.retry_attempts = 0;
			current.next_billing_at =
				this.subscriptionService.resolveNextBillingAt(current);

			await manager.save(current);

			return RenewalOutcomeEnum.RENEWED;
		});
	}

	/**
	 * A failed attempt. The next one is `retry_interval` days on while retries remain; after the
	 * last, the row waits for the grace period to end and lapses then - unless the document is paid
	 * first, which step 2 still finds.
	 */
	private async recordFailure(
		entry: SubscriptionEntity,
		invoiceId: EntityId | null,
		reason: string,
		now: Date,
	): Promise<RenewalOutcome> {
		return dataSource.transaction(async (manager) => {
			const current = await this.lockActive(manager, entry.id);

			if (!current) {
				return RenewalOutcomeEnum.SKIPPED;
			}

			const attempts = current.retry_attempts + 1;

			await this.writeEvidence(manager, {
				subscription_id: current.id,
				invoice_id: invoiceId,
				status: SubscriptionEvidenceStatusEnum.FAILED,
				attempt: attempts,
				period_end: this.subscriptionService.getNextPeriod(current).end,
				fail_reason: reason,
			});

			const graceEnd = addCalendarInterval(
				current.current_period_end,
				'day',
				current.grace_period,
			);

			const retriesLeft = attempts <= current.retry_count;

			current.retry_attempts = attempts;

			if (!retriesLeft && now >= graceEnd) {
				current.status = SubscriptionStatusEnum.EXPIRED;
				current.ended_at = now;
				current.next_billing_at = null;

				await manager.save(current);

				return RenewalOutcomeEnum.EXPIRED;
			}

			current.next_billing_at = retriesLeft
				? addCalendarInterval(now, 'day', current.retry_interval)
				: graceEnd;

			await manager.save(current);

			return RenewalOutcomeEnum.FAILED;
		});
	}

	/** Auto-renew is off and the paid period is over: the cancel asked for takes effect. */
	private async endAtPeriodEnd(
		id: EntityId,
		now: Date,
	): Promise<RenewalOutcome> {
		return dataSource.transaction(async (manager) => {
			const current = await this.lockActive(manager, id);

			if (
				!current ||
				current.auto_renew ||
				current.renewal_invoice_id ||
				current.current_period_end > now
			) {
				return RenewalOutcomeEnum.SKIPPED;
			}

			current.status = SubscriptionStatusEnum.CANCELED;
			current.ended_at = current.current_period_end;
			current.canceled_at = current.canceled_at ?? now;
			current.next_billing_at = null;

			await manager.save(current);

			return RenewalOutcomeEnum.CANCELED;
		});
	}

	/** Drops a pointer to a document that no longer bills anything, if it still points there. */
	private async releaseInvoice(
		entry: SubscriptionEntity,
		invoiceId: EntityId,
	): Promise<void> {
		await dataSource
			.getRepository(SubscriptionEntity)
			.update(
				{ id: entry.id, renewal_invoice_id: invoiceId },
				{ renewal_invoice_id: null },
			);
	}

	/** The row locked for writing, or null when it is gone or no longer `active`. */
	private async lockActive(
		manager: EntityManager,
		id: EntityId,
	): Promise<SubscriptionEntity | null> {
		const current = await manager
			.getRepository(SubscriptionEntity)
			.findOne({
				where: { id: id },
				lock: { mode: 'pessimistic_write' },
			});

		return current?.status === SubscriptionStatusEnum.ACTIVE
			? current
			: null;
	}

	private async writeEvidence(
		manager: EntityManager,
		data: Pick<
			SubscriptionEvidenceEntity,
			| 'subscription_id'
			| 'invoice_id'
			| 'status'
			| 'attempt'
			| 'period_end'
			| 'fail_reason'
		>,
	): Promise<void> {
		await manager.save(
			manager.create(SubscriptionEvidenceEntity, {
				...data,
				response_data: null,
			}),
		);
	}

	private readInvoice(id: EntityId) {
		return dataSource.getRepository(InvoiceEntity).findOne({
			select: { id: true, status: true, payment_status: true },
			where: { id: id },
		});
	}

	/** Step 1 - served by `IDX_subscription_current_period_end`. */
	private async findEndingIds(now: Date): Promise<EntityId[]> {
		const rows = await dataSource
			.getRepository(SubscriptionEntity)
			.createQueryBuilder('subscription')
			.select('subscription.id', 'id')
			.where('subscription.status = :status', {
				status: SubscriptionStatusEnum.ACTIVE,
			})
			.andWhere('subscription.current_period_end <= :now', { now: now })
			.andWhere('subscription.auto_renew = false')
			.andWhere('subscription.renewal_invoice_id IS NULL')
			.orderBy('subscription.current_period_end', 'ASC')
			.limit(RUN_BATCH)
			.getRawMany<{ id: EntityId }>();

		return rows.map((row) => row.id);
	}

	/** Step 2 - the open renewals whose document is paid, through `IDX_subscription_renewal_invoice_id`. */
	private async findPaidIds(): Promise<EntityId[]> {
		const rows = await dataSource
			.getRepository(SubscriptionEntity)
			.createQueryBuilder('subscription')
			.innerJoin(
				InvoiceEntity,
				'invoice',
				'invoice.id = subscription.renewal_invoice_id',
			)
			.select('subscription.id', 'id')
			.where('subscription.status = :status', {
				status: SubscriptionStatusEnum.ACTIVE,
			})
			.andWhere('invoice.status = :issued', {
				issued: InvoiceStatusEnum.ISSUED,
			})
			.andWhere('invoice.payment_status = :paid', {
				paid: InvoicePaymentStatusEnum.PAID,
			})
			.limit(RUN_BATCH)
			.getRawMany<{ id: EntityId }>();

		return rows.map((row) => row.id);
	}

	/** Step 3 - served by `IDX_subscription_next_billing_at`, oldest due first. */
	private async findDueIds(now: Date): Promise<EntityId[]> {
		const rows = await dataSource
			.getRepository(SubscriptionEntity)
			.createQueryBuilder('subscription')
			.select('subscription.id', 'id')
			.where('subscription.status = :status', {
				status: SubscriptionStatusEnum.ACTIVE,
			})
			.andWhere('subscription.next_billing_at <= :now', { now: now })
			.orderBy('subscription.next_billing_at', 'ASC')
			.limit(RUN_BATCH)
			.getRawMany<{ id: EntityId }>();

		return rows.map((row) => row.id);
	}
}

/** The reason an attempt failed, as it is stored - an error's message, or what was thrown. */
function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export const subscriptionRenewalService = new SubscriptionRenewalService(
	subscriptionService,
);
