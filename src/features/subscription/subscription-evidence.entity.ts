import {
	Check,
	Column,
	CreateDateColumn,
	Entity,
	Index,
	JoinColumn,
	ManyToOne,
} from 'typeorm';
import type InvoiceEntity from '@/features/invoice/invoice.entity';
import type SubscriptionEntity from '@/features/subscription/subscription.entity';
import { EntityIdAbstract } from '@/shared/abstracts/entity-id.abstract';
import type { EntityId } from '@/shared/types/entity-id.type';

export const SubscriptionEvidenceStatusEnum = {
	SUCCESS: 'success',
	FAILED: 'failed',
} as const;

export type SubscriptionEvidenceStatus =
	(typeof SubscriptionEvidenceStatusEnum)[keyof typeof SubscriptionEvidenceStatusEnum];

const ENTITY_TABLE_NAME = 'subscription_evidence';

/**
 * The audit trail of a subscription's renewals: one row per collection attempt, written by the
 * renewal cron and never edited.
 *
 * - `success` - the renewal document was settled and the period moved forward
 * - `failed` - an attempt found it still unpaid (`fail_reason`), a payment gateway refused it, or
 *   the document could not be raised or issued at all - then `invoice_id` is null or names the
 *   draft left standing
 *
 * `response_data` is the gateway's answer when one charges the attempt; nothing does yet, so it is
 * null. Not cached: it is only ever read as a subscription's history, a list nobody re-reads.
 */
@Entity({
	name: ENTITY_TABLE_NAME,
	schema: 'public',
	comment: 'Used to track renewal attempts for subscriptions.',
})
@Check(`(attempt > 0)`)
export default class SubscriptionEvidenceEntity extends EntityIdAbstract {
	static readonly NAME: string = ENTITY_TABLE_NAME;
	static readonly HAS_CACHE: boolean = false;

	@Column('uuid', { nullable: false })
	@Index('IDX_subscription_evidence_subscription_id')
	subscription_id!: EntityId;

	@Column('uuid', {
		nullable: true,
		comment: 'The renewal document; null when raising it was what failed',
	})
	@Index('IDX_subscription_evidence_invoice_id')
	invoice_id!: EntityId | null;

	@Column({
		type: 'enum',
		enum: SubscriptionEvidenceStatusEnum,
		nullable: false,
	})
	status!: SubscriptionEvidenceStatus;

	@Column('smallint', {
		nullable: false,
		comment: 'Which collection attempt of the renewal this was, from 1',
	})
	attempt!: number;

	@Column('timestamp', {
		nullable: false,
		comment: 'End of the period the renewal was for',
	})
	period_end!: Date;

	@Column('jsonb', {
		nullable: true,
		comment:
			'Response data from the payment gateway. For example: { "transaction_id": "1234567890" }',
	})
	response_data!: Record<string, unknown> | null;

	@Column('text', { nullable: true })
	fail_reason!: string | null;

	@CreateDateColumn({ type: 'timestamp', nullable: false })
	recorded_at!: Date;

	// RELATIONS
	@ManyToOne('SubscriptionEntity', {
		onDelete: 'CASCADE',
	})
	@JoinColumn({ name: 'subscription_id' })
	subscription!: SubscriptionEntity;

	// RESTRICT: the evidence row is the audit trail for a renewal, so the invoice it charged
	// against has to stay reachable for as long as the evidence does
	@ManyToOne('InvoiceEntity', {
		onDelete: 'RESTRICT',
	})
	@JoinColumn({ name: 'invoice_id' })
	invoice?: InvoiceEntity | null;
}
